import fs from "fs/promises";
import os from "os";
import path from "path";
import { Storage } from "@google-cloud/storage";
import { ImageAnnotatorClient } from "@google-cloud/vision";

type VisionClients = {
  storage: Storage;
  visionClient: ImageAnnotatorClient;
  bucketName: string;
};

function buildVisionClients(): VisionClients | null {
  const credentialsJson = process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON;
  const bucketName = process.env.GCS_BUCKET;

  if (!credentialsJson || !bucketName) {
    return null;
  }

  const credentials = JSON.parse(credentialsJson);
  if (credentials.private_key) {
    credentials.private_key = credentials.private_key.replace(/\\n/g, "\n");
  }

  return {
    storage: new Storage({ credentials }),
    visionClient: new ImageAnnotatorClient({ credentials }),
    bucketName,
  };
}

export const isVisionConfigured = () => Boolean(buildVisionClients());

export async function extractTextFromPdfWithVision(
  fileBuffer: Buffer,
  fileName: string,
): Promise<string> {
  const clients = buildVisionClients();
  if (!clients) return "";

  const tempPath = path.join(os.tmpdir(), `${Date.now()}-${fileName}`);
  const bucket = clients.storage.bucket(clients.bucketName);
  let gcsUri = "";
  let outputPrefix = "";

  try {
    await fs.writeFile(tempPath, fileBuffer);

    const destination = `uploads/${Date.now()}-${fileName}`;
    await bucket.upload(tempPath, { destination });
    gcsUri = `gs://${clients.bucketName}/${destination}`;

    outputPrefix = `output/${Date.now()}/`;
    const request = {
      requests: [
        {
          inputConfig: {
            gcsSource: { uri: gcsUri },
            mimeType: "application/pdf",
          },
          features: [{ type: "DOCUMENT_TEXT_DETECTION" as const }],
          outputConfig: {
            gcsDestination: {
              uri: `gs://${clients.bucketName}/${outputPrefix}`,
            },
            batchSize: 1,
          },
        },
      ],
    };

    const [operation] =
      await clients.visionClient.asyncBatchAnnotateFiles(request);
    await operation.promise();

    const [files] = await bucket.getFiles({ prefix: outputPrefix });
    let fullText = "";

    for (const file of files) {
      const [content] = await file.download();
      const json = JSON.parse(content.toString()) as {
        responses?: Array<{ fullTextAnnotation?: { text?: string } }>;
      };

      for (const response of json.responses || []) {
        if (response.fullTextAnnotation?.text) {
          fullText += `${response.fullTextAnnotation.text}\n`;
        }
      }
    }

    return fullText;
  } catch (error) {
    console.error("Vision OCR failed:", error);
    return "";
  } finally {
    await fs.unlink(tempPath).catch(() => {});

    if (gcsUri) {
      const filePath = gcsUri.replace(`gs://${clients.bucketName}/`, "");
      await bucket
        .file(filePath)
        .delete()
        .catch(() => {});
    }

    if (outputPrefix) {
      const [outputFiles] = await bucket
        .getFiles({ prefix: outputPrefix })
        .catch(() => [[] as any]);
      await Promise.all(
        (outputFiles || []).map((file: any) => file.delete().catch(() => {})),
      );
    }
  }
}
