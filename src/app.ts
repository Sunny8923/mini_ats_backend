import express from "express";
import candidateRoutes from "./modules/candidate/candidate.routes";
import authRoutes from "./modules/auth/auth.routes";
import jobRoutes from "./modules/job/job.routes";
import { tenantMiddleware } from "./middlewares/tenant.middleware";
import { sendError } from "./utils/apiResponse";

const app = express();

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    res.header("Access-Control-Allow-Origin", origin);
  }
  res.header("Vary", "Origin");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  return next();
});

app.use(express.json({ limit: "1mb" }));

app.use("/auth", authRoutes);
app.use("/candidates", tenantMiddleware, candidateRoutes);
app.use("/jobs", tenantMiddleware, jobRoutes);

app.use((_req, res) =>
  sendError(res, { code: "NOT_FOUND", message: "Route not found" }, 404),
);

app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error?.code === "LIMIT_FILE_SIZE") {
    return sendError(
      res,
      { code: "FILE_TOO_LARGE", message: "Uploaded file exceeds the size limit" },
      413,
    );
  }

  if (error?.message?.includes("Unsupported")) {
    return sendError(
      res,
      { code: "UNSUPPORTED_FILE_TYPE", message: error.message },
      400,
    );
  }

  return sendError(
    res,
    { code: "INTERNAL_ERROR", message: error?.message || "Internal server error" },
    500,
  );
});

export default app;
