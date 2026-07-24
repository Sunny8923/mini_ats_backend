import { tenantPrisma } from "../../prisma/tenantPrisma";
import { prisma } from "../../prisma/client";
import { Prisma } from "@prisma/client";
import path from "path";
import mammoth from "mammoth";
import { parse } from "csv-parse/sync";
import { openai } from "../../config/openai";
import { AppError, optionalString } from "../../utils/apiResponse";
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
  const email = normalizeEmail(
    optionalString(data.email, "email", { maxLength: 255 }),
  );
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
    const existing = await tenantPrisma.candidate.findFirst({
      where: { email },
    });
    if (existing) {
      throw new AppError(
        409,
        "DUPLICATE_CANDIDATE",
        "Candidate email already exists",
      );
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
    select: candidatePublicSelect,
  });
};

const MAX_LIST_SKILLS = 25;
const MAX_SKILL_TOKEN_LEN = 80;

export type CandidateListQuery = {
  page: number;
  limit: number;
  location?: string;
  hometown?: string;
  pincode?: string;
  minExperience?: number;
  maxExperience?: number;
  skills: string[];
  industry?: string;
  company?: string;
  designation?: string;
  department?: string;
  qualification?: string;
  search?: string;
};

export type CandidateListResponse = {
  items: PublicCandidate[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

function queryParamString(value: unknown, maxLen: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const raw = Array.isArray(value) ? value[0] : value;
  const s = String(raw).trim();
  if (!s) return undefined;
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function queryParamNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const raw = Array.isArray(value) ? value[0] : value;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return n;
}

function clampExperienceYears(n: number) {
  return Math.min(55, Math.max(0, n));
}

function parseSkillsFromQuery(value: unknown): string[] {
  const rawTokens: string[] = [];
  const pushSplit = (chunk: string) => {
    for (const piece of chunk.split(/[,;|]/)) {
      const t = piece.trim().slice(0, MAX_SKILL_TOKEN_LEN);
      if (t) rawTokens.push(t);
    }
  };
  if (Array.isArray(value)) {
    for (const v of value) pushSplit(String(v));
  } else if (value !== undefined && value !== null && value !== "") {
    pushSplit(String(value));
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of rawTokens) {
    const key = t.toLowerCase();
    if (seen.has(key) || out.length >= MAX_LIST_SKILLS) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

/** Parse `GET /candidates` query string (pagination + filters). */
export function parseCandidateListQuery(
  query: Record<string, unknown>,
): CandidateListQuery {
  let page = Math.floor(Number(query.page ?? query.p) || 1);
  let limit = Math.floor(
    Number(query.limit ?? query.pageSize ?? query.perPage) || 20,
  );
  if (!Number.isFinite(page) || page < 1) page = 1;
  if (!Number.isFinite(limit) || limit < 1) limit = 20;
  limit = Math.min(100, limit);

  let minExperience = queryParamNumber(query.minExperience ?? query.minExp);
  let maxExperience = queryParamNumber(query.maxExperience ?? query.maxExp);
  if (minExperience !== undefined)
    minExperience = clampExperienceYears(minExperience);
  if (maxExperience !== undefined)
    maxExperience = clampExperienceYears(maxExperience);
  if (
    minExperience !== undefined &&
    maxExperience !== undefined &&
    minExperience > maxExperience
  ) {
    const t = minExperience;
    minExperience = maxExperience;
    maxExperience = t;
  }

  return {
    page,
    limit,
    location: queryParamString(query.location, 200),
    hometown: queryParamString(query.hometown, 200),
    pincode: queryParamString(query.pincode, 20),
    minExperience,
    maxExperience,
    skills: parseSkillsFromQuery(query.skills ?? query.skill),
    industry: queryParamString(query.industry, 120),
    company: queryParamString(query.company ?? query.currentCompany, 200),
    designation: queryParamString(
      query.designation ?? query.currentDesignation,
      200,
    ),
    department: queryParamString(query.department, 150),
    qualification: queryParamString(query.qualification, 250),
    search: queryParamString(query.search ?? query.q, 200),
  };
}

function buildCandidateListWhere(
  filters: CandidateListQuery,
): Prisma.CandidateWhereInput {
  const clauses: Prisma.CandidateWhereInput[] = [];

  if (filters.search) {
    const s = filters.search;
    clauses.push({
      OR: [
        { name: { contains: s, mode: "insensitive" } },
        { email: { contains: s, mode: "insensitive" } },
        { phone: { contains: s, mode: "insensitive" } },
      ],
    });
  }

  if (filters.location) {
    const l = filters.location;
    clauses.push({
      OR: [
        { currentLocation: { contains: l, mode: "insensitive" } },
        { preferredLocation: { contains: l, mode: "insensitive" } },
        { hometown: { contains: l, mode: "insensitive" } },
        { pincode: { contains: l, mode: "insensitive" } },
      ],
    });
  }

  if (filters.hometown) {
    clauses.push({
      hometown: { contains: filters.hometown, mode: "insensitive" },
    });
  }

  if (filters.pincode) {
    clauses.push({
      pincode: { contains: filters.pincode, mode: "insensitive" },
    });
  }

  if (
    filters.minExperience !== undefined ||
    filters.maxExperience !== undefined
  ) {
    clauses.push({
      totalExperienceYears: {
        ...(filters.minExperience !== undefined
          ? { gte: filters.minExperience }
          : {}),
        ...(filters.maxExperience !== undefined
          ? { lte: filters.maxExperience }
          : {}),
      },
    });
  }

  if (filters.industry) {
    clauses.push({
      industry: { contains: filters.industry, mode: "insensitive" },
    });
  }
  if (filters.company) {
    clauses.push({
      currentCompany: { contains: filters.company, mode: "insensitive" },
    });
  }
  if (filters.designation) {
    clauses.push({
      currentDesignation: {
        contains: filters.designation,
        mode: "insensitive",
      },
    });
  }
  if (filters.department) {
    clauses.push({
      department: { contains: filters.department, mode: "insensitive" },
    });
  }
  if (filters.qualification) {
    clauses.push({
      qualification: { contains: filters.qualification, mode: "insensitive" },
    });
  }

  for (const skill of filters.skills) {
    clauses.push({
      OR: [
        { resumeText: { contains: skill, mode: "insensitive" } },
        { currentDesignation: { contains: skill, mode: "insensitive" } },
        { qualification: { contains: skill, mode: "insensitive" } },
        { department: { contains: skill, mode: "insensitive" } },
        { industry: { contains: skill, mode: "insensitive" } },
        { currentCompany: { contains: skill, mode: "insensitive" } },
      ],
    });
  }

  if (!clauses.length) return {};
  if (clauses.length === 1) return clauses[0]!;
  return { AND: clauses };
}

export const getCandidates = async (
  query: CandidateListQuery,
): Promise<CandidateListResponse> => {
  const where = buildCandidateListWhere(query);
  const skip = (query.page - 1) * query.limit;

  const [total, items] = await Promise.all([
    tenantPrisma.candidate.count({ where }),
    tenantPrisma.candidate.findMany({
      where,
      select: candidatePublicSelect,
      orderBy: { createdAt: "desc" },
      skip,
      take: query.limit,
    }),
  ]);

  return {
    items,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
};

export const deleteCandidate = async (id: string) => {
  const candidateId = optionalString(id, "id", { maxLength: 64 });
  if (!candidateId) {
    throw new AppError(400, "VALIDATION_ERROR", "Candidate id is required");
  }

  const deleted = await tenantPrisma.candidate.delete({
    where: { id: candidateId },
  });

  if (!deleted) {
    throw new AppError(404, "CANDIDATE_NOT_FOUND", "Candidate not found");
  }

  return { id: deleted.id };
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

/** Fields exposed on list/detail APIs (no resume body, embeddings, or hashes). */
export const candidatePublicSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  currentCompany: true,
  totalExperienceYears: true,
  currentDesignation: true,
  currentLocation: true,
  currentSalary: true,
  department: true,
  expectedSalary: true,
  qualification: true,
  hometown: true,
  industry: true,
  noticePeriodDays: true,
  pincode: true,
  preferredLocation: true,
  skills: true,
  resumeUrl: true,
  createdAt: true,
} satisfies Prisma.CandidateSelect;

export type PublicCandidate = Prisma.CandidateGetPayload<{
  select: typeof candidatePublicSelect;
}>;

export type ParsedResumeFromAi = {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  currentCompany?: string | null;
  totalExperienceYears?: number | null;
  currentDesignation?: string | null;
  currentLocation?: string | null;
  currentSalary?: string | null;
  department?: string | null;
  expectedSalary?: string | null;
  qualification?: string | null;
  hometown?: string | null;
  industry?: string | null;
  noticePeriodDays?: number | null;
  pincode?: string | null;
  preferredLocation?: string | null;
  skills?: unknown;
};

function clampNumber(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

function aiString(value: unknown, maxLength: number): string | undefined {
  if (value === null || value === undefined) return undefined;
  const s = String(value).trim();
  if (!s) return undefined;
  return s.length > maxLength ? s.slice(0, maxLength) : s;
}

function normalizeSkillsJson(
  value: unknown,
): Prisma.InputJsonValue | undefined {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    const out = value
      .map((item) => String(item).trim())
      .filter(Boolean)
      .slice(0, 200);
    return out.length ? out : undefined;
  }
  if (typeof value === "string") {
    const parts = value
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 200);
    return parts.length ? parts : undefined;
  }
  return undefined;
}

function normalizeTotalExpYears(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const n =
    typeof value === "number"
      ? value
      : Number(String(value).replace(/[^\d.]/g, ""));
  if (!Number.isFinite(n) || n < 0) return undefined;
  return clampNumber(n, 0, 55);
}

function normalizeNoticeDays(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const n =
    typeof value === "number"
      ? value
      : parseInt(String(value).replace(/\D/g, "").slice(0, 4), 10);
  if (!Number.isFinite(n)) return undefined;
  return Math.round(clampNumber(n, 0, 730));
}

function prismaDataFromParsedResume(parsed: ParsedResumeFromAi) {
  return {
    phone: aiString(parsed.phone, 40)?.replace(/\s+/g, " "),
    currentCompany: aiString(parsed.currentCompany, 200),
    totalExperienceYears: normalizeTotalExpYears(parsed.totalExperienceYears),
    currentDesignation: aiString(parsed.currentDesignation, 200),
    currentLocation: aiString(parsed.currentLocation, 200),
    currentSalary: aiString(parsed.currentSalary, 120),
    department: aiString(parsed.department, 150),
    expectedSalary: aiString(parsed.expectedSalary, 120),
    qualification: aiString(parsed.qualification, 500),
    hometown: aiString(parsed.hometown, 200),
    industry: aiString(parsed.industry, 200),
    noticePeriodDays: normalizeNoticeDays(parsed.noticePeriodDays),
    pincode: aiString(parsed.pincode, 20),
    preferredLocation: aiString(parsed.preferredLocation, 300),
    skills: normalizeSkillsJson(parsed.skills),
  };
}

/** Lowercased text used for keyword / skill overlap (resume + structured skills). */
export function candidateProfileTextLower(candidate: {
  resumeText?: string | null;
  skills?: Prisma.JsonValue | null;
}): string {
  const chunks: string[] = [String(candidate.resumeText || "")];
  const raw = candidate.skills;
  if (Array.isArray(raw)) {
    for (const item of raw) chunks.push(String(item));
  } else if (typeof raw === "string") {
    chunks.push(raw);
  }
  return chunks.join(" ").toLowerCase();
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

async function parseResumeBuffer(file: {
  originalname: string;
  buffer: Buffer;
}) {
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

async function extractCandidateWithOpenAI(
  resumeText: string,
): Promise<ParsedResumeFromAi> {
  const prompt = `Extract all candidate profile fields from this resume. Return STRICT JSON with exactly these keys (use null when unknown or not stated; use [] for skills only when truly no skills found):
{
  "name": string | null,
  "email": string | null,
  "phone": string | null,
  "currentCompany": string | null,
  "totalExperienceYears": number | null,
  "currentDesignation": string | null,
  "currentLocation": string | null,
  "currentSalary": string | null,
  "department": string | null,
  "expectedSalary": string | null,
  "qualification": string | null,
  "hometown": string | null,
  "industry": string | null,
  "noticePeriodDays": number | null,
  "pincode": string | null,
  "preferredLocation": string | null,
  "skills": string[]
}

Rules:
- totalExperienceYears: total professional experience in years (number only, e.g. 4.5). null if unclear.
- skills: technical and professional skills as a flat array of short strings (cap at 40 items). [] if none found.
- noticePeriodDays: integer calendar days if stated (e.g. 60 for "2 months"); null if not stated.
- Do not invent employers, numbers, or salaries; use null when absent.
- Preserve salary wording when given (e.g. "12 LPA", "$80000").

Resume:
${resumeText.slice(0, 14000)}`;

  const completion = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          "You are an expert resume parser. Return only valid JSON matching the user schema.",
      },
      { role: "user", content: prompt },
    ],
  });

  const raw = completion.choices[0]?.message?.content || "{}";
  return JSON.parse(raw) as ParsedResumeFromAi;
}

export const createCandidateFromResume = async (file: Express.Multer.File) => {
  return createCandidateFromResumeFileData(
    {
      originalname: file.originalname,
      buffer: file.buffer,
      mimetype: file.mimetype,
    },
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
        create: (args: any) =>
          tenantPrismaCandidateWithTenant(tenantId).create(args),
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

  let parsed: ParsedResumeFromAi = {};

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
  const profile = prismaDataFromParsedResume(parsed);
  const candidateData = {
    name: aiString(parsed.name, 150),
    email: candidateEmail,
    ...profile,
    resumeUrl: file.resumeUrl || undefined,
    resumeText: text.slice(0, 15000),
    resumeHash: file.resumeHash,
    resumeEmbedding: resumeEmbedding as Prisma.InputJsonValue | undefined,
  };

  const candidate = await candidateOps.create({
    data: candidateData,
    select: candidatePublicSelect,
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
  const raw = Array.isArray(skills) ? skills : String(skills).split(/[,;|]/);
  return raw.map((skill) => skill.trim().toLowerCase()).filter(Boolean);
}

/** Unknown years do not fail the gate (embedding + skills still apply). */
export function candidateMeetsJobExperienceYears(
  totalExperienceYears: number | null | undefined,
  jobMin: number | null | undefined,
  jobMax: number | null | undefined,
): boolean {
  if (totalExperienceYears == null || !Number.isFinite(totalExperienceYears)) {
    return true;
  }
  if (jobMin != null && totalExperienceYears < jobMin) return false;
  if (jobMax != null && totalExperienceYears > jobMax) return false;
  return true;
}

export function matchSkillsAgainstHaystack(
  requiredSkills: string[],
  haystack: string,
): { matchedSkills: string[]; missingSkills: string[] } {
  const matchedSkills = requiredSkills.filter((skill) => {
    if (!skill) return false;
    if (haystack.includes(skill)) return true;
    const compact = skill.replace(/\s+/g, "");
    return compact.length >= 2 && haystack.includes(compact);
  });
  const missingSkills = requiredSkills.filter(
    (s) => !matchedSkills.includes(s),
  );
  return { matchedSkills, missingSkills };
}

/**
 * When the JD lists skills: short lists require full coverage; long AI lists use majority overlap.
 */
export function passesRequiredSkillsFilter(
  requiredSkills: string[],
  matchedCount: number,
): boolean {
  if (!requiredSkills.length) return true;
  // Requiring 100% overlap is too strict for real resumes/JDs (synonyms, phrasing, parser noise).
  // Allow partial overlap with a practical floor so relevant profiles are not dropped.
  if (requiredSkills.length <= 4) return matchedCount >= 1;
  if (requiredSkills.length <= 10)
    return matchedCount >= Math.ceil(requiredSkills.length * 0.4);
  const need = Math.ceil(requiredSkills.length * 0.5);
  return matchedCount >= need;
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

  const requiredSkills = [...new Set(normalizeSkills(options.skills))];
  const candidates = await tenantPrisma.candidate.findMany();
  const candidatesWithEmbeddings = candidates.filter(
    (candidate: any) => toEmbeddingArray(candidate.resumeEmbedding).length,
  ).length;

  const ranked = candidates
    .flatMap((candidate: any) => {
      const candidateEmbedding = toEmbeddingArray(candidate.resumeEmbedding);

      const haystack = candidateProfileTextLower(candidate);
      const { matchedSkills, missingSkills } = matchSkillsAgainstHaystack(
        requiredSkills,
        haystack,
      );
      const skillRatio = requiredSkills.length
        ? matchedSkills.length / requiredSkills.length
        : 0;
      const embeddingScore = candidateEmbedding.length
        ? cosineSimilarity(jdEmbedding, candidateEmbedding)
        : undefined;
      const score =
        embeddingScore !== undefined
          ? requiredSkills.length
            ? embeddingScore * 0.75 + skillRatio * 0.25
            : embeddingScore
          : requiredSkills.length
            ? skillRatio
            : 0;

      return [
        {
          candidate: {
            id: candidate.id,
            name: candidate.name,
            email: candidate.email,
            phone: candidate.phone,
            currentCompany: candidate.currentCompany,
            totalExperienceYears: candidate.totalExperienceYears,
            currentDesignation: candidate.currentDesignation,
            skills: candidate.skills,
            resumeUrl: candidate.resumeUrl,
            createdAt: candidate.createdAt,
          },
          score,
          matchedSkills,
          missingSkills,
        },
      ];
    })
    .filter((result) =>
      passesRequiredSkillsFilter(requiredSkills, result.matchedSkills.length),
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(Math.max(Number(options.topK) || 10, 1), 50));

  return {
    totalCandidatesScored: candidatesWithEmbeddings,
    returned: ranked.length,
    results: ranked,
  };
};

/** CSV header aliases → Candidate model fields (deterministic, no AI required). */
const FIELD_MAP: Record<string, string[]> = {
  name: ["name", "full_name", "candidate_name", "candidate", "fullname"],
  email: ["email", "email_id", "emailid", "mail", "e_mail"],
  phone: [
    "phone",
    "mobile",
    "contact",
    "phone_number",
    "mobile_number",
    "contact_number",
    "cellphone",
  ],
  totalExperience: [
    "experience",
    "exp",
    "total_experience",
    "years_experience",
    "total_experience_years",
    "experience_years",
    "yrs_experience",
    "work_experience",
  ],
  skills: [
    "skills",
    "skill",
    "skill_set",
    "skills_set",
    "technical_skills",
    "key_skills",
    "primary_skills",
    "tech_stack",
  ],
  currentLocation: [
    "current_location",
    "location",
    "city",
    "current_city",
    "present_location",
    "address",
    "base_location",
  ],
  preferredLocation: [
    "preferred_location",
    "preferred_locations",
    "pref_location",
    "desired_location",
    "relocation",
  ],
  hometown: ["hometown", "home_town", "native", "native_place", "home_city"],
  pincode: ["pincode", "pin_code", "pin", "zip", "zipcode", "zip_code", "postal"],
  currentCompany: [
    "current_company",
    "company",
    "organization",
    "organisation",
    "employer",
    "current_employer",
  ],
  currentDesignation: [
    "current_designation",
    "designation",
    "title",
    "job_title",
    "role",
    "current_role",
    "position",
  ],
  department: ["department", "dept", "function", "team"],
  industry: ["industry", "domain", "sector"],
  qualification: [
    "qualification",
    "education",
    "degree",
    "highest_qualification",
    "educational_qualification",
  ],
  currentSalary: [
    "current_salary",
    "salary",
    "ctc",
    "current_ctc",
    "present_ctc",
  ],
  expectedSalary: [
    "expected_salary",
    "expected_ctc",
    "exp_ctc",
    "desired_salary",
  ],
  noticePeriodDays: [
    "notice_period_days",
    "notice_period",
    "notice",
    "notice_days",
    "np",
  ],
};

const STANDARD_CSV_FIELDS = [
  "name",
  "email",
  "phone",
  "totalExperience",
  "skills",
  "currentLocation",
  "preferredLocation",
  "hometown",
  "pincode",
  "currentCompany",
  "currentDesignation",
  "department",
  "industry",
  "qualification",
  "currentSalary",
  "expectedSalary",
  "noticePeriodDays",
] as const;

type StandardCsvField = (typeof STANDARD_CSV_FIELDS)[number];

type MappedCsvCandidate = {
  name?: string;
  email?: string;
  phone?: string;
  totalExperience?: number;
  skills?: string[];
  currentLocation?: string;
  preferredLocation?: string;
  hometown?: string;
  pincode?: string;
  currentCompany?: string;
  currentDesignation?: string;
  department?: string;
  industry?: string;
  qualification?: string;
  currentSalary?: string;
  expectedSalary?: string;
  noticePeriodDays?: number;
};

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

function trimCell(value: unknown, maxLength = 500): string | undefined {
  if (value === null || value === undefined) return undefined;
  const s = String(value).trim();
  if (!s) return undefined;
  return s.length > maxLength ? s.slice(0, maxLength) : s;
}

/** Accepts "5", "5.5", "5 years", "5+", "5 yrs" etc. */
function parseExperienceYears(raw?: string): number | undefined {
  if (!raw) return undefined;
  const direct = Number(raw);
  if (Number.isFinite(direct)) return normalizeTotalExpYears(direct);
  const match = String(raw).match(/(\d+(?:\.\d+)?)/);
  if (!match) return undefined;
  return normalizeTotalExpYears(Number(match[1]));
}

function parseSkillsFromCsvCell(raw?: string): string[] | undefined {
  if (!raw) return undefined;
  const skills = normalizeSkills(raw).slice(0, 80);
  return skills.length ? skills : undefined;
}

async function getAiHeaderMapping(headers: string[]) {
  const cacheKey = generateHeaderKey(headers);
  const cached = headerMappingCache.get(cacheKey);
  if (cached) return cached;

  try {
    const prompt = `Map CSV headers to these candidate fields only: ${STANDARD_CSV_FIELDS.join(", ")}.
Return STRICT JSON object where keys are original CSV headers and values are mapped fields.
Use currentLocation for present city/location and preferredLocation for preferred/desired location.
Map skill columns to skills. If a header does not map confidently, omit it.

Headers:
${JSON.stringify(headers)}`;

    const completion = await withTimeout(
      openai.chat.completions.create({
        model: "gpt-4o-mini",
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "You map CSV headers to candidate profile fields for an ATS.",
          },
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

function assignMappedField(
  mapped: Record<string, string | undefined>,
  target: string,
  value: string | undefined,
) {
  if (!value || mapped[target]) return;
  mapped[target] = value;
}

function mapCsvRow(
  row: Record<string, string>,
  aiMapping: Record<string, string> = {},
): MappedCsvCandidate {
  const raw: Record<string, string | undefined> = {};

  // Deterministic alias-based mapping first.
  for (const [target, aliases] of Object.entries(FIELD_MAP)) {
    for (const [sourceKey, value] of Object.entries(row)) {
      const normalized = normalizeHeaderKey(sourceKey);
      if (aliases.includes(normalized)) {
        assignMappedField(raw, target, trimCell(value));
        break;
      }
    }
  }

  // AI mapping fills gaps for unpredictable client headers.
  for (const [sourceKey, value] of Object.entries(row)) {
    const target = aiMapping[normalizeHeaderKey(sourceKey)] as
      | StandardCsvField
      | undefined;
    if (!target) continue;
    assignMappedField(raw, target, trimCell(value));
  }

  // Exact header fallbacks (already-normalized column names).
  for (const field of STANDARD_CSV_FIELDS) {
    if (!raw[field] && row[field] != null) {
      assignMappedField(raw, field, trimCell(row[field]));
    }
  }

  const email = raw.email?.toLowerCase();
  const skills = parseSkillsFromCsvCell(raw.skills);

  return {
    name: raw.name,
    email: email && /\S+@\S+\.\S+/.test(email) ? email : undefined,
    phone: raw.phone?.replace(/\D/g, "").slice(-10) || undefined,
    totalExperience: parseExperienceYears(raw.totalExperience),
    skills,
    currentLocation: raw.currentLocation,
    preferredLocation: raw.preferredLocation,
    hometown: raw.hometown,
    pincode: raw.pincode,
    currentCompany: raw.currentCompany,
    currentDesignation: raw.currentDesignation,
    department: raw.department,
    industry: raw.industry,
    qualification: raw.qualification,
    currentSalary: raw.currentSalary,
    expectedSalary: raw.expectedSalary,
    noticePeriodDays: normalizeNoticeDays(raw.noticePeriodDays),
  };
}

function buildCsvProfileText(
  mapped: MappedCsvCandidate,
  row: Record<string, string>,
) {
  const lines = [
    mapped.name ? `Name: ${mapped.name}` : "",
    mapped.email ? `Email: ${mapped.email}` : "",
    mapped.phone ? `Phone: ${mapped.phone}` : "",
    mapped.totalExperience !== undefined
      ? `Experience: ${mapped.totalExperience} years`
      : "",
    mapped.skills?.length ? `Skills: ${mapped.skills.join(", ")}` : "",
    mapped.currentLocation ? `Current location: ${mapped.currentLocation}` : "",
    mapped.preferredLocation
      ? `Preferred location: ${mapped.preferredLocation}`
      : "",
    mapped.hometown ? `Hometown: ${mapped.hometown}` : "",
    mapped.pincode ? `Pincode: ${mapped.pincode}` : "",
    mapped.currentCompany ? `Company: ${mapped.currentCompany}` : "",
    mapped.currentDesignation
      ? `Designation: ${mapped.currentDesignation}`
      : "",
    mapped.department ? `Department: ${mapped.department}` : "",
    mapped.industry ? `Industry: ${mapped.industry}` : "",
    mapped.qualification ? `Qualification: ${mapped.qualification}` : "",
    mapped.currentSalary ? `Current salary: ${mapped.currentSalary}` : "",
    mapped.expectedSalary ? `Expected salary: ${mapped.expectedSalary}` : "",
    mapped.noticePeriodDays !== undefined
      ? `Notice period: ${mapped.noticePeriodDays} days`
      : "",
    `Raw row: ${Object.entries(row)
      .map(([key, value]) => `${key}: ${value}`)
      .join("; ")}`,
  ];
  return lines.filter(Boolean).join("\n");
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

      const profileText = buildCsvProfileText(mapped, row);
      const resumeEmbedding = await generateEmbedding(profileText);

      const created = await tenantPrisma.candidate.create({
        data: {
          name: mapped.name,
          email: mapped.email,
          phone: mapped.phone,
          totalExperienceYears: mapped.totalExperience,
          skills: mapped.skills
            ? (mapped.skills as Prisma.InputJsonValue)
            : undefined,
          currentLocation: mapped.currentLocation,
          preferredLocation: mapped.preferredLocation,
          hometown: mapped.hometown,
          pincode: mapped.pincode,
          currentCompany: mapped.currentCompany,
          currentDesignation: mapped.currentDesignation,
          department: mapped.department,
          industry: mapped.industry,
          qualification: mapped.qualification,
          currentSalary: mapped.currentSalary,
          expectedSalary: mapped.expectedSalary,
          noticePeriodDays: mapped.noticePeriodDays,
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
        skillsCount: mapped.skills?.length ?? 0,
        currentLocation: mapped.currentLocation,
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

/** Latest in-progress resume upload for the tenant (survives page navigation). */
export const getActiveResumeUploadJob = async (tenantId: string) => {
  return tenantPrisma.uploadJob.findUnique({
    where: {
      tenantId,
      status: { in: ["queued", "processing"] },
    },
    orderBy: { createdAt: "desc" },
  });
};
