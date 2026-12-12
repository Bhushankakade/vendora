import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary } from 'cloudinary';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export interface StoredFileResult {
  fileUrl: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  provider: string;
}

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly uploadDir = path.resolve(process.cwd(), 'uploads');
  private readonly cloudinaryReady: boolean = false;

  constructor(private readonly configService: ConfigService) {
    if (!fs.existsSync(this.uploadDir)) {
      fs.mkdirSync(this.uploadDir, { recursive: true });
    }

    const isTest = this.configService.get<string>('NODE_ENV') === 'test';

    const cloudName = this.configService.get<string>('CLOUDINARY_CLOUD_NAME');
    const cloudKey = this.configService.get<string>('CLOUDINARY_API_KEY');
    const cloudSecret = this.configService.get<string>('CLOUDINARY_API_SECRET');
    if (!isTest && cloudName && cloudKey && cloudSecret) {
      cloudinary.config({
        cloud_name: cloudName,
        api_key: cloudKey,
        api_secret: cloudSecret,
        secure: true,
      });
      this.cloudinaryReady = true;
      this.logger.log(`Cloudinary storage initialized (${cloudName})`);
    }
  }

  async saveFile(
    file: Express.Multer.File,
    folder: 'products' | 'kyc' | 'disputes' = 'products',
  ): Promise<StoredFileResult> {
    if (!file || !file.buffer) {
      throw new BadRequestException('File payload is required');
    }

    const allowedMimes = new Set([
      'image/jpeg',
      'image/png',
      'image/webp',
      'application/pdf',
    ]);
    if (!allowedMimes.has(file.mimetype)) {
      throw new BadRequestException(
        `Unsupported file type: ${file.mimetype}. Allowed: jpeg, png, webp, pdf`,
      );
    }

    const ext = path.extname(file.originalname || '').toLowerCase() || '.bin';
    const safeName = `${folder}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;

    const imageProvider = (
      this.configService.get<string>('IMAGE_STORAGE_PROVIDER') ?? 'local'
    ).toLowerCase();
    const fileProvider = (
      this.configService.get<string>('STORAGE_PROVIDER') ?? 'local'
    ).toLowerCase();

    const useCloudinary =
      this.cloudinaryReady &&
      (fileProvider === 'cloudinary' ||
        (file.mimetype.startsWith('image/') && imageProvider === 'cloudinary'));

    if (useCloudinary) {
      const uploaded = await new Promise<{
        secure_url: string;
        public_id: string;
      }>((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            folder: `vendora/${folder}`,
            public_id: path.parse(safeName).name,
            resource_type: 'auto',
          },
          (error, result) => {
            if (error || !result) {
              return reject(error ?? new Error('Cloudinary upload failed'));
            }
            resolve(result);
          },
        );
        stream.end(file.buffer);
      });
      return {
        fileUrl: uploaded.secure_url,
        filename: uploaded.public_id,
        mimeType: file.mimetype,
        sizeBytes: file.size,
        provider: 'cloudinary',
      };
    }

    const targetDir = path.join(this.uploadDir, folder);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    await fs.promises.writeFile(path.join(targetDir, safeName), file.buffer);

    const prefix = this.configService.get<string>('API_PREFIX') ?? 'api/v1';
    return {
      fileUrl: `/${prefix}/storage/files/${folder}/${safeName}`,
      filename: safeName,
      mimeType: file.mimetype,
      sizeBytes: file.size,
      provider: 'local',
    };
  }

  resolveLocalFilePath(folder: string, filename: string): string {
    const cleanFolder = path.basename(folder);
    const cleanName = path.basename(filename);
    const fullPath = path.join(this.uploadDir, cleanFolder, cleanName);
    if (!fs.existsSync(fullPath)) {
      throw new NotFoundException('File not found');
    }
    return fullPath;
  }
}
