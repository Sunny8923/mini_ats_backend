import { Response } from "express";

type ErrorBody = {
  code: string;
  message: string;
  details?: unknown;
};

export class AppError extends Error {
  statusCode: number;
  code: string;
  details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function sendSuccess(
  res: Response,
  data: unknown,
  message = "OK",
  statusCode = 200,
) {
  return res.status(statusCode).json({
    success: true,
    message,
    data,
  });
}

export function sendError(res: Response, error: ErrorBody, statusCode = 500) {
  return res.status(statusCode).json({
    success: false,
    error,
  });
}

export function handleControllerError(
  res: Response,
  error: unknown,
  fallbackCode: string,
  fallbackMessage: string,
) {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  ) {
    return sendError(
      res,
      {
        code: "DUPLICATE_RECORD",
        message: "A record with the same unique value already exists",
      },
      409,
    );
  }

  if (error instanceof AppError) {
    return sendError(
      res,
      {
        code: error.code,
        message: error.message,
        details: error.details,
      },
      error.statusCode,
    );
  }

  const message = error instanceof Error ? error.message : fallbackMessage;
  return sendError(
    res,
    {
      code: fallbackCode,
      message: message || fallbackMessage,
    },
    500,
  );
}

export function requireString(
  value: unknown,
  field: string,
  options: { minLength?: number; maxLength?: number } = {},
) {
  if (typeof value !== "string") {
    throw new AppError(400, "VALIDATION_ERROR", `${field} must be a string`);
  }

  const trimmed = value.trim();
  if (options.minLength && trimmed.length < options.minLength) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      `${field} must be at least ${options.minLength} characters`,
    );
  }
  if (options.maxLength && trimmed.length > options.maxLength) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      `${field} must be at most ${options.maxLength} characters`,
    );
  }

  return trimmed;
}

export function optionalString(
  value: unknown,
  field: string,
  options: { maxLength?: number } = {},
) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") {
    throw new AppError(400, "VALIDATION_ERROR", `${field} must be a string`);
  }

  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (options.maxLength && trimmed.length > options.maxLength) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      `${field} must be at most ${options.maxLength} characters`,
    );
  }
  return trimmed;
}

export function optionalNumber(
  value: unknown,
  field: string,
  options: { min?: number; max?: number } = {},
) {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new AppError(400, "VALIDATION_ERROR", `${field} must be a number`);
  }
  if (options.min !== undefined && parsed < options.min) {
    throw new AppError(400, "VALIDATION_ERROR", `${field} must be >= ${options.min}`);
  }
  if (options.max !== undefined && parsed > options.max) {
    throw new AppError(400, "VALIDATION_ERROR", `${field} must be <= ${options.max}`);
  }
  return parsed;
}

export function parseTopK(value: unknown) {
  return optionalNumber(value, "topK", { min: 1, max: 50 });
}
