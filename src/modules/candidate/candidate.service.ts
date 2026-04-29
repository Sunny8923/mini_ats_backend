import { tenantPrisma } from "../../prisma/tenantPrisma";
import { prisma } from "../../prisma/client";
import { Prisma } from "@prisma/client";
import path from "path";
import mammoth from "mammoth";
import { parse } from "csv-parse/sync";
import { openai } from "../../config/openai";
import {
  AppError,
  optionalString,
} from "../../utils/apiResponse";
import {
  extractTextFromPdfWithVision,
  isVisionConfigured,
} from "../../utils/vision";
import { resumeUploadQueue } from "../../queues/resume.queue";

export const createCandidate = async (data: {
  name?: string;
  email?: string;
  resumeText?: string;
}) => {
  const name = optionalString(data.name, "name", { maxLength: 150 });
  const email = normalizeEmail(optionalString(data.email, "email", { maxLength: 255 }));
  const resumeText = optionalString(data.resumeText, "resumeText");

  if (email && !/\S+@\S+\.\S+/.test(email)) {
    throw new AppError(400, "VALIDATION_ERROR", "email must be valid");
  }
  if (!name && !email && !resumeText) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "At least one of name, email, or resumeText is required",
    );
  }

  if (email) {
    const existing = await tenantPrisma.candidate.findFirst({ where: { email } });
    if (existing) {
      throw new AppError(409, "DUPLICATE_CANDIDATE", "Candidate email already exists");
    }
  }

  const resumeEmbedding = resumeText
    ? await generateEmbedding(resumeText)
    : undefined;

  return tenantPrisma.candidate.create({
    data: {
      name,
      email,
      resumeText,
      resumeEmbedding,
    },
  });
};

export const getCandidates = async () => {
  return tenantPrisma.candidate.findMany();
};

function cleanResumeText(text: string) {
  return text
    .replace(/\r/g, "")
    .replace(/\n{2,}/g, "\n")
    .replace(/\t/g, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/[^\x00-\x7F]/g, "")
    .replace(/Page \d+ of \d+/gi, "")
    .replace(/[•●▪]/g, "-")
    .trim();
}

function extractBasicInfo(text: string) {
  const emailMatch = text.match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i);
  return {
    email: emailMatch ? emailMatch[0].toLowerCase() : null,
  };
}

const EMBEDDING_MODEL =
  process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small";

function normalizeEmail(email?: string | null) {
  return email?.trim().toLowerCase() || undefined;
}

export async function generateEmbedding(text: string) {
  const input = cleanResumeText(text).slice(0, 30000);
  if (!input) return undefined;

  try {
    const response = await openai.embeddings.create({
      model: EMBEDDING_MODEL,
      input,
    });
    return response.data[0]?.embedding;
  } catch (error) {
    console.warn("OpenAI embedding failed");
    return undefined;
  }
}

async function parseResumeBuffer(file: { originalname: string; buffer: Buffer }) {
  const ext = path.extname(file.originalname).toLowerCase();

  if (ext === ".pdf") {
    try {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const pdf = await pdfjs.getDocument({ data: new Uint8Array(file.buffer) })
        .promise;
      let text = "";
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        const lines = content.items.map((item: any) => item.str || "");
        text += `${lines.join(" ")}\n`;
      }
      return text;
    } catch (error) {
      console.error("PDF parse failed:", error);
      return "";
    }
  }

  if (ext === ".docx" || ext === ".doc") {
    const docData = await mammoth.extractRawText({ buffer: file.buffer });
    return docData.value || "";
  }

  if (ext === ".txt") {
    return file.buffer.toString("utf8");
  }

  return "";
}

export async function extractTextFromDocumentFileData(file: ResumeFileData) {
  let text = cleanResumeText(await parseResumeBuffer(file));
  const ext = path.extname(file.originalname).toLowerCase();
  const wordCount = text ? text.split(/\s+/).length : 0;
  const weakText = !text || text.length < 500 || wordCount < 50;

  if (ext === ".pdf" && weakText && isVisionConfigured()) {
    const visionText = await extractTextFromPdfWithVision(
      file.buffer,
      file.originalname,
    );
    if (visionText && visionText.length > 200) {
      text = cleanResumeText(visionText);
    }
  }

  return text;
}

async function extractCandidateWithOpenAI(resumeText: string) {
  const prompt = `Extract candidate data from this resume and return STRICT JSON:
{
  "name": string | null,
  "email": string | null
}

Rules:
- Return null for missing fields
- Do not invent values

Resume:
${resumeText.slice(0, 12000)}`;

  const completion = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          "You are an expert resume parser. Return only valid structured JSON.",
      },
      { role: "user", content: prompt },
    ],
  });

  const raw = completion.choices[0]?.message?.content || "{}";
  return JSON.parse(raw) as { name?: string | null; email?: string | null };
}

export const createCandidateFromResume = async (file: Express.Multer.File) => {
  return createCandidateFromResumeFileData(
    { originalname: file.originalname, buffer: file.buffer, mimetype: file.mimetype },
    undefined,
  );
};

export type ResumeFileData = {
  originalname: string;
  buffer: Buffer;
  mimetype?: string;
  resumeUrl?: string | null;
  resumeHash?: string;
};

export const createCandidateFromResumeFileData = async (
  file: ResumeFileData,
  tenantId?: string,
) => {
  const candidateOps = tenantId
    ? {
        findFirst: (args: any) =>
          tenantPrismaCandidateWithTenant(tenantId).findFirst(args),
        create: (args: any) => tenantPrismaCandidateWithTenant(tenantId).create(args),
      }
    : tenantPrisma.candidate;

  if (file.resumeHash) {
    const existing = await candidateOps.findFirst({
      where: { resumeHash: file.resumeHash },
    });
    if (existing) {
      return { candidate: existing, status: "duplicate" as const };
    }
  }

  const text = await extractTextFromDocumentFileData(file);

  if (!text || text.length < 100) {
    throw new Error("Resume text is empty or unreadable");
  }

  const basic = extractBasicInfo(text);
  const basicEmail = normalizeEmail(basic.email);
  if (basicEmail) {
    const existing = await candidateOps.findFirst({
      where: { email: basicEmail },
    });
    if (existing) {
      return { candidate: existing, status: "duplicate" as const };
    }
  }

  let parsed: { name?: string | null; email?: string | null } = {};

  try {
    parsed = await extractCandidateWithOpenAI(text);
  } catch (error) {
    console.warn("OpenAI extraction failed, using basic extraction");
  }

  const candidateEmail = normalizeEmail(parsed.email || basicEmail);

  if (candidateEmail) {
    const existing = await candidateOps.findFirst({
      where: { email: candidateEmail },
    });
    if (existing) {
      return { candidate: existing, status: "duplicate" as const };
    }
  }

  const resumeEmbedding = await generateEmbedding(text);
  const candidateData = {
    name: parsed.name || undefined,
    email: candidateEmail,
    resumeUrl: file.resumeUrl || undefined,
    resumeText: text.slice(0, 15000),
    resumeHash: file.resumeHash,
    resumeEmbedding: resumeEmbedding as Prisma.InputJsonValue | undefined,
  };

  const candidate = await candidateOps.create({
    data: candidateData,
  });

  return { candidate, status: "created" as const };
};

function tenantPrismaCandidateWithTenant(tenantId: string) {
  return {
    findFirst: async (args: any = {}) =>
      prisma.candidate.findFirst({
        ...args,
        where: { ...args.where, tenantId },
      }),
    create: async (args: any) =>
      prisma.candidate.create({
        ...args,
        data: { ...args.data, tenantId },
      }),
  };
}

export function toEmbeddingArray(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is number => typeof item === "number");
}

export function cosineSimilarity(a: number[], b: number[]) {
  const length = Math.min(a.length, b.length);
  if (!length) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  if (!normA || !normB) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function normalizeSkills(skills?: string[] | string) {
  if (!skills) return [];
  const raw = Array.isArray(skills) ? skills : skills.split(",");
  return raw
    .map((skill) => skill.trim().toLowerCase())
    .filter(Boolean);
}

export const matchCandidatesFromJobDescription = async (
  file: ResumeFileData,
  options: { topK?: number; skills?: string[] | string } = {},
) => {
  const jdText = await extractTextFromDocumentFileData(file);
  if (!jdText || jdText.length < 50) {
    throw new Error("Job description text is empty or unreadable");
  }

  const jdEmbedding = await generateEmbedding(jdText);
  if (!jdEmbedding?.length) {
    throw new Error("Unable to generate job description embedding");
  }

  const requiredSkills = normalizeSkills(options.skills);
  const candidates = await tenantPrisma.candidate.findMany();
  const candidatesWithEmbeddings = candidates.filter(
    (candidate: any) => toEmbeddingArray(candidate.resumeEmbedding).length,
  ).length;

  const ranked = candidates
    .flatMap((candidate: any) => {
      const candidateEmbedding = toEmbeddingArray(candidate.resumeEmbedding);
      if (!candidateEmbedding.length) return [];

      const resumeText = String(candidate.resumeText || "").toLowerCase();
      const matchedSkills = requiredSkills.filter((skill) =>
        resumeText.includes(skill),
      );
      const missingSkills = requiredSkills.filter(
        (skill) => !matchedSkills.includes(skill),
      );

      return [{
        candidate: {
          id: candidate.id,
          name: candidate.name,
          email: candidate.email,
          resumeUrl: candidate.resumeUrl,
          createdAt: candidate.createdAt,
        },
        score: cosineSimilarity(jdEmbedding, candidateEmbedding),
        matchedSkills,
        missingSkills,
      }];
    })
    .filter((result) => !requiredSkills.length || result.matchedSkills.length)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(Math.max(Number(options.topK) || 10, 1), 50));

  return {
    totalCandidatesScored: candidatesWithEmbeddings,
    returned: ranked.length,
    results: ranked,
  };
};

const FIELD_MAP: Record<string, string[]> = {
  name: ["name", "full_name", "candidate_name"],
  email: ["email", "email_id", "emailid"],
  phone: ["phone", "mobile", "contact", "phone_number"],
  totalExperience: ["experience", "exp", "total_experience", "years_experience"],
};

const STANDARD_CSV_FIELDS = ["name", "email", "phone", "totalExperience"] as const;
const headerMappingCache = new Map<string, Record<string, string>>();

function normalizeHeaderKey(key: string) {
  return key.toLowerCase().replace(/[^\w]/g, "_").replace(/_+/g, "_").trim();
}

function generateHeaderKey(headers: string[]) {
  return headers
    .map((h) => h.trim().toLowerCase())
    .sort()
    .join("|");
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error("Operation timeout")), ms),
    ),
  ]);
}

async function getAiHeaderMapping(headers: string[]) {
  const cacheKey = generateHeaderKey(headers);
  const cached = headerMappingCache.get(cacheKey);
  if (cached) return cached;

  try {
    const prompt = `Map CSV headers to these fields only: ${STANDARD_CSV_FIELDS.join(", ")}.
Return STRICT JSON object where keys are original CSV headers and values are mapped fields.
If a header does not map confidently, omit it.

Headers:
${JSON.stringify(headers)}`;

    const completion = await withTimeout(
      openai.chat.completions.create({
        model: "gpt-4o-mini",
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: "You map CSV headers to candidate fields." },
          { role: "user", content: prompt },
        ],
      }),
      2500,
    );

    const content = completion.choices[0]?.message?.content || "{}";
    const parsed = JSON.parse(content) as Record<string, string>;
    const normalized: Record<string, string> = {};

    for (const [key, value] of Object.entries(parsed)) {
      if ((STANDARD_CSV_FIELDS as readonly string[]).includes(value)) {
        normalized[normalizeHeaderKey(key)] = value;
      }
    }

    headerMappingCache.set(cacheKey, normalized);
    return normalized;
  } catch {
    return {};
  }
}

function mapCsvRow(
  row: Record<string, string>,
  aiMapping: Record<string, string> = {},
) {
  const mapped: {
    name?: string;
    email?: string;
    phone?: string;
    totalExperience?: string;
  } = {};

  // Deterministic alias-based mapping first.
  for (const [target, aliases] of Object.entries(FIELD_MAP)) {
    for (const [sourceKey, value] of Object.entries(row)) {
      const normalized = normalizeHeaderKey(sourceKey);
      if (aliases.includes(normalized)) {
        if (target === "name") mapped.name = value?.trim();
        if (target === "email") mapped.email = value?.trim();
        if (target === "phone") mapped.phone = value?.trim();
        if (target === "totalExperience") mapped.totalExperience = value?.trim();
        break;
      }
    }
  }

  // AI mapping fills gaps for unpredictable client headers.
  for (const [sourceKey, value] of Object.entries(row)) {
    const target = aiMapping[normalizeHeaderKey(sourceKey)];
    if (target === "name" && !mapped.name) mapped.name = value?.trim();
    if (target === "email" && !mapped.email) mapped.email = value?.trim();
    if (target === "phone" && !mapped.phone) mapped.phone = value?.trim();
    if (target === "totalExperience" && !mapped.totalExperience) {
      mapped.totalExperience = value?.trim();
    }
  }

  if (!mapped.email && row.email) mapped.email = String(row.email).trim();
  if (!mapped.name && row.name) mapped.name = String(row.name).trim();
  if (!mapped.phone && row.phone) mapped.phone = String(row.phone).trim();
  if (!mapped.totalExperience && row.totalExperience) {
    mapped.totalExperience = String(row.totalExperience).trim();
  }

  const normalizedPhone = mapped.phone?.replace(/\D/g, "").slice(-10) || undefined;
  const totalExpNumber =
    mapped.totalExperience && !Number.isNaN(Number(mapped.totalExperience))
      ? Number(mapped.totalExperience)
      : undefined;

  return {
    name: mapped.name || undefined,
    email:
      mapped.email && /\S+@\S+\.\S+/.test(mapped.email)
        ? mapped.email.toLowerCase()
        : undefined,
    phone: normalizedPhone,
    totalExperience: totalExpNumber,
  };
}

export const createCandidatesFromCsv = async (file: Express.Multer.File) => {
  const records = parse(file.buffer, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
  }) as Record<string, string>[];

  if (!records.length) {
    return {
      total: 0,
      created: 0,
      duplicate: 0,
      skipped: 0,
      error: 0,
      results: [],
    };
  }

  const headers = Object.keys(records[0] || {});
  const aiMapping = await getAiHeaderMapping(headers);

  const seen = new Set<string>();
  const results: Array<Record<string, unknown>> = [];

  for (let i = 0; i < records.length; i++) {
    const row = records[i];
    try {
      const mapped = mapCsvRow(row, aiMapping);
      if (!mapped.email) {
        results.push({
          row: i + 1,
          status: "skipped",
          reason: "Missing/invalid email",
          phone: mapped.phone,
          totalExperience: mapped.totalExperience,
        });
        continue;
      }

      if (seen.has(mapped.email)) {
        results.push({
          row: i + 1,
          status: "duplicate_csv",
          email: mapped.email,
          phone: mapped.phone,
          totalExperience: mapped.totalExperience,
        });
        continue;
      }
      seen.add(mapped.email);

      const existing = await tenantPrisma.candidate.findFirst({
        where: { email: mapped.email },
      });
      if (existing) {
        results.push({
          row: i + 1,
          status: "duplicate_db",
          candidateId: existing.id,
          email: existing.email,
          phone: mapped.phone,
          totalExperience: mapped.totalExperience,
        });
        continue;
      }

      const profileText = [
        mapped.name ? `Name: ${mapped.name}` : "",
        mapped.email ? `Email: ${mapped.email}` : "",
        mapped.phone ? `Phone: ${mapped.phone}` : "",
        mapped.totalExperience !== undefined
          ? `Experience: ${mapped.totalExperience} years`
          : "",
        `Raw row: ${Object.entries(row)
          .map(([key, value]) => `${key}: ${value}`)
          .join("; ")}`,
      ]
        .filter(Boolean)
        .join("\n");
      const resumeEmbedding = await generateEmbedding(profileText);

      const created = await tenantPrisma.candidate.create({
        data: {
          name: mapped.name,
          email: mapped.email,
          resumeText: profileText.slice(0, 15000),
          resumeEmbedding: resumeEmbedding as Prisma.InputJsonValue | undefined,
        },
      });

      results.push({
        row: i + 1,
        status: "created",
        candidateId: created.id,
        email: created.email,
        phone: mapped.phone,
        totalExperience: mapped.totalExperience,
      });
    } catch (error: any) {
      results.push({
        row: i + 1,
        status: "error",
        error: error?.message || "Row processing failed",
      });
    }
  }

  return {
    total: results.length,
    created: results.filter((r) => r.status === "created").length,
    duplicate: results.filter(
      (r) => r.status === "duplicate_csv" || r.status === "duplicate_db",
    ).length,
    skipped: results.filter((r) => r.status === "skipped").length,
    error: results.filter((r) => r.status === "error").length,
    results,
  };
};

export const createResumeUploadJob = async (
  files: Express.Multer.File[],
  tenantId: string,
) => {
  const uploadJob = await prisma.uploadJob.create({
    data: {
      tenantId,
      status: "queued",
      total: files.length,
      processed: 0,
      results: [],
    },
  });

  await resumeUploadQueue.add(
    "resume-upload",
    {
      tenantId,
      uploadJobId: uploadJob.id,
      files: files.map((file) => ({
        originalname: file.originalname,
        bufferBase64: file.buffer.toString("base64"),
      })),
    },
    {
      attempts: 3,
      backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: true,
      removeOnFail: false,
    },
  );

  await prisma.uploadJob.update({
    where: { id: uploadJob.id },
    data: { status: "processing" },
  });

  return uploadJob;
};

export const getUploadJobById = async (jobId: string) => {
  return tenantPrisma.uploadJob.findUnique({
    where: { id: jobId },
  });
};
