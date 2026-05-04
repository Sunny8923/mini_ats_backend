import multer from "multer";
import path from "path";

const storage = multer.memoryStorage();

const allowedExtensions = new Set([".pdf", ".doc", ".docx", ".txt"]);
const allowedCsvExtensions = new Set([".csv"]);

function fileFilter(
  _req: Express.Request,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback,
) {
  const ext = path.extname(file.originalname).toLowerCase();
  if (!allowedExtensions.has(ext)) {
    cb(new Error("Unsupported document format. Use pdf/doc/docx/txt."));
    return;
  }

  cb(null, true);
}

export const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 10 * 1024 * 1024,
  },
});

function csvFileFilter(
  _req: Express.Request,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback,
) {
  const ext = path.extname(file.originalname).toLowerCase();
  if (!allowedCsvExtensions.has(ext)) {
    cb(new Error("Unsupported file format. Use csv."));
    return;
  }

  cb(null, true);
}

export const uploadCsv = multer({
  storage,
  fileFilter: csvFileFilter,
  limits: {
    fileSize: 10 * 1024 * 1024,
  },
});
