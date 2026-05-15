import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { tenantContext } from "../utils/tenantContext";
import { sendError } from "../utils/apiResponse";

export interface TenantRequest extends Request {
  tenantId?: string;
}

export const tenantMiddleware = (
  req: TenantRequest,
  res: Response,
  next: NextFunction,
) => {
  const authHeader = req.headers.authorization;

  if (!authHeader?.startsWith("Bearer ")) {
    return sendError(
      res,
      { code: "AUTH_REQUIRED", message: "Bearer token is required" },
      401,
    );
  }

  const token = authHeader.split(" ")[1];

  try {
    const decoded: any = jwt.verify(token, process.env.JWT_SECRET!);

    const tenantId = decoded.tenantId;
    if (typeof tenantId !== "string" || !tenantId) {
      return sendError(
        res,
        { code: "INVALID_TOKEN", message: "Token is missing tenant context" },
        401,
      );
    }
    req.tenantId = tenantId;

    tenantContext.run({ tenantId }, () => {
      next();
    });
  } catch (err) {
    return sendError(
      res,
      { code: "INVALID_TOKEN", message: "Invalid or expired token" },
      401,
    );
  }
};

/**
 * Re-enters AsyncLocalStorage tenant scope.
 * Useful for multipart routes where upstream middleware chains may lose ALS context.
 */
export const ensureTenantContext = (
  req: TenantRequest,
  res: Response,
  next: NextFunction,
) => {
  if (!req.tenantId) {
    return sendError(
      res,
      { code: "AUTH_REQUIRED", message: "Missing tenant context" },
      401,
    );
  }

  tenantContext.run({ tenantId: req.tenantId }, () => {
    next();
  });
};
