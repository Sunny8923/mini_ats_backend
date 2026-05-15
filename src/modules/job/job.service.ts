import { Prisma } from "@prisma/client";
import { openai } from "../../config/openai";
import { tenantPrisma } from "../../prisma/tenantPrisma";
import {
  AppError,
  optionalNumber,
  optionalString,
  requireString,
} from "../../utils/apiResponse";
import {
  candidateMeetsJobExperienceYears,
  candidateProfileTextLower,
  cosineSimilarity,
  extractTextFromDocumentFileData,
  generateEmbedding,
  matchSkillsAgainstHaystack,
  normalizeSkills,
  passesRequiredSkillsFilter,
  ResumeFileData,
  toEmbeddingArray,
} from "../candidate/candidate.service";

type CreateJobInput = {
  title?: string;
  company?: string;
  descriptionText: string;
  skills?: string[] | string;
  minExperience?: number | string;
  maxExperience?: number | string;
  sourceUrl?: string;
};

type ParsedJob = {
  title?: string | null;
  company?: string | null;
  skills?: string[] | null;
  minExperience?: number | null;
  maxExperience?: number | null;
};

function normalizeParsedSkills(skills?: string[] | string | null) {
  const normalized = normalizeSkills(skills || undefined);
  return normalized.length ? normalized : undefined;
}

function coerceJobExperienceYears(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return undefined;
  return Math.round(Math.min(80, Math.max(0, n)));
}

async function parseJobWithOpenAI(descriptionText: string): Promise<ParsedJob> {
  const prompt = `Extract job data from this job description and return STRICT JSON:
{
  "title": string | null,
  "company": string | null,
  "skills": string[] | null,
  "minExperience": number | null,
  "maxExperience": number | null
}

Rules:
- Return null for missing fields
- Do not invent values
- skills: at most 15 distinct must-have technical / professional keywords (short, normalized, e.g. "typescript", "kubernetes")
- minExperience / maxExperience: total years required if stated (integers); null if not stated

Job description:
${descriptionText.slice(0, 14000)}`;

  const completion = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          "You are an expert ATS job description parser. Return only valid structured JSON.",
      },
      { role: "user", content: prompt },
    ],
  });

  const raw = completion.choices[0]?.message?.content || "{}";
  return JSON.parse(raw) as ParsedJob;
}

async function createJobRecord(input: CreateJobInput) {
  const descriptionText = requireString(input.descriptionText, "descriptionText", {
    minLength: 20,
  });
  const minExperience = optionalNumber(input.minExperience, "minExperience", {
    min: 0,
    max: 80,
  });
  const maxExperience = optionalNumber(input.maxExperience, "maxExperience", {
    min: 0,
    max: 80,
  });

  if (
    minExperience !== undefined &&
    maxExperience !== undefined &&
    minExperience > maxExperience
  ) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "minExperience cannot be greater than maxExperience",
    );
  }

  const jobEmbedding = await generateEmbedding(descriptionText);
  const skills = normalizeParsedSkills(input.skills);

  return tenantPrisma.job.create({
    data: {
      title: optionalString(input.title, "title", { maxLength: 180 }),
      company: optionalString(input.company, "company", { maxLength: 180 }),
      descriptionText,
      skills: skills as Prisma.InputJsonValue | undefined,
      minExperience,
      maxExperience,
      sourceUrl: optionalString(input.sourceUrl, "sourceUrl", { maxLength: 1000 }),
      jobEmbedding: jobEmbedding as Prisma.InputJsonValue | undefined,
    },
  });
}

export async function createJob(input: CreateJobInput) {
  return createJobRecord(input);
}

export async function createJobFromDocument(file: ResumeFileData) {
  const descriptionText = await extractTextFromDocumentFileData(file);
  if (!descriptionText || descriptionText.length < 50) {
    throw new AppError(
      400,
      "UNREADABLE_DOCUMENT",
      "Job description text is empty or unreadable",
    );
  }

  let parsed: ParsedJob = {};
  try {
    parsed = await parseJobWithOpenAI(descriptionText);
  } catch (error) {
    console.warn("OpenAI job parsing failed, saving raw job text");
  }

  let minExp = coerceJobExperienceYears(parsed.minExperience);
  let maxExp = coerceJobExperienceYears(parsed.maxExperience);
  if (minExp !== undefined && maxExp !== undefined && minExp > maxExp) {
    const t = minExp;
    minExp = maxExp;
    maxExp = t;
  }

  const skillsList = Array.isArray(parsed.skills)
    ? parsed.skills.filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, 20)
    : undefined;

  return createJobRecord({
    title: parsed.title || undefined,
    company: parsed.company || undefined,
    descriptionText,
    skills: skillsList,
    minExperience: minExp,
    maxExperience: maxExp,
  });
}

export async function getJobs() {
  return tenantPrisma.job.findMany({
    orderBy: { createdAt: "desc" },
  });
}

export async function getJobById(jobId: string) {
  return tenantPrisma.job.findFirst({
    where: { id: jobId },
  });
}

export async function matchCandidatesForJob(
  jobId: string,
  options: { topK?: number; skills?: string[] | string } = {},
) {
  const job = await getJobById(jobId);
  if (!job) {
    throw new AppError(404, "JOB_NOT_FOUND", "Job not found");
  }

  let jobEmbedding = toEmbeddingArray(job.jobEmbedding);
  if (!jobEmbedding.length) {
    const generated = await generateEmbedding(job.descriptionText);
    jobEmbedding = generated || [];
    if (jobEmbedding.length) {
      await tenantPrisma.job.update({
        where: { id: job.id },
        data: { jobEmbedding: jobEmbedding as Prisma.InputJsonValue },
      });
    }
  }

  if (!jobEmbedding.length) {
    throw new AppError(502, "EMBEDDING_FAILED", "Unable to generate job embedding");
  }

  const jobSkills = normalizeParsedSkills(job.skills as string[] | null) || [];
  const requiredSkills = [
    ...new Set([...jobSkills, ...normalizeSkills(options.skills)]),
  ];
  const candidates = await tenantPrisma.candidate.findMany();
  const ranked = candidates
    .flatMap((candidate: any) => {
      const candidateEmbedding = toEmbeddingArray(candidate.resumeEmbedding);

      if (
        !candidateMeetsJobExperienceYears(
          candidate.totalExperienceYears,
          job.minExperience,
          job.maxExperience,
        )
      ) {
        return [];
      }

      const haystack = candidateProfileTextLower(candidate);
      const { matchedSkills, missingSkills } = matchSkillsAgainstHaystack(
        requiredSkills,
        haystack,
      );
      const skillRatio = requiredSkills.length
        ? matchedSkills.length / requiredSkills.length
        : 0;
      const embeddingScore = candidateEmbedding.length
        ? cosineSimilarity(jobEmbedding, candidateEmbedding)
        : undefined;
      const score =
        embeddingScore !== undefined
          ? requiredSkills.length
            ? embeddingScore * 0.75 + skillRatio * 0.25
            : embeddingScore
          : requiredSkills.length
            ? skillRatio
            : 0;

      return [{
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
      }];
    })
    .filter((result) =>
      passesRequiredSkillsFilter(requiredSkills, result.matchedSkills.length),
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(Math.max(Number(options.topK) || 10, 1), 50));

  return {
    job: {
      id: job.id,
      title: job.title,
      company: job.company,
      skills: job.skills,
      minExperience: job.minExperience,
      maxExperience: job.maxExperience,
    },
    totalCandidatesScored: candidates.filter(
      (candidate: any) => toEmbeddingArray(candidate.resumeEmbedding).length,
    ).length,
    returned: ranked.length,
    results: ranked,
  };
}
