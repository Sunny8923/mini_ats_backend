import path from "path";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const r2Client =
  process.env.R2_ENDPOINT &&
  process.env.R2_ACCESS_KEY &&
  process.env.R2_SECRET_KEY
    ? new S3Client({
        region: "auto",
        endpoint: process.env.R2_ENDPOINT,
        credentials: {
          accessKeyId: process.env.R2_ACCESS_KEY,
          secretAccessKey: process.env.R2_SECRET_KEY,
        },
      })
    : null;

function inferContentType(fileName: string, given?: string) {
  if (given) return given;
  const ext = path.extname(fileName).toLowerCase();
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".doc") return "application/msword";
  if (ext === ".docx") {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (ext === ".txt") return "text/plain";
  return "application/octet-stream";
}

export const isR2Configured = () =>
  Boolean(
    r2Client && process.env.R2_BUCKET && process.env.R2_PUBLIC_URL,
  );

export async function uploadResumeToR2(file: {
  originalname: string;
  buffer: Buffer;
  mimetype?: string;
}) {
  if (!isR2Configured()) return null;

  const key = `resumes/${Date.now()}-${path.basename(file.originalname)}`;
  const bucket = process.env.R2_BUCKET!;
  const contentType = inferContentType(file.originalname, file.mimetype);

  await r2Client!.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: file.buffer,
      ContentType: contentType,
    }),
  );

  return `${process.env.R2_PUBLIC_URL}/${key}`;
}
