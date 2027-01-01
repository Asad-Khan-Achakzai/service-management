import fileType from 'file-type';
import { INTAKE_ATTACHMENT_CATEGORY, JSON_IMAGE_CATEGORIES, SELFIE_ATTACHMENT_CATEGORY } from '@vsp/shared';
import { AppError } from '../../core/errors';
import { saveUpload } from '../../core/files/file-service';
import { logger } from '../../core/logger';

const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp']);
const JSON_CATEGORIES = new Set<string>(JSON_IMAGE_CATEGORIES);

export async function uploadFile(who: string, input: { mime: string; dataBase64: string; category?: string }): Promise<unknown> {
  const category = input.category ?? 'general';
  try {
    if (category === INTAKE_ATTACHMENT_CATEGORY) {
      throw new AppError('VALIDATION', 'Intake files must be uploaded with multipart POST /files/upload');
    }
    if (!JSON_CATEGORIES.has(category)) throw new AppError('VALIDATION', 'This file category cannot use the image upload path');
    const data = Buffer.from(input.dataBase64, 'base64');
    if (data.byteLength === 0 || data.byteLength > 900_000) throw new AppError('VALIDATION', 'The file is empty or larger than 900 KB');
    const sniffed = await fileType.fromBuffer(data);
    if (!sniffed || !ALLOWED.has(sniffed.mime)) throw new AppError('VALIDATION', 'Only JPEG, PNG, or WebP images can be uploaded');
    const saved = await saveUpload({
      data,
      mime: sniffed.mime,
      category,
      sensitive: category === SELFIE_ATTACHMENT_CATEGORY,
      uploadedBy: who
    });
    return { id: String(saved._id), mime: saved.mime, size: saved.size, category: saved.category };
  } catch (err) {
    logger.warn({ err, who, category }, 'image upload failed');
    throw err;
  }
}
