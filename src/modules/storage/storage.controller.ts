import {
  Controller,
  Get,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { StorageService } from './storage.service';

@ApiTags('File Storage')
@Controller('storage')
export class StorageController {
  constructor(private readonly storageService: StorageService) {}

  @Post('upload')
  @ApiBearerAuth()
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({
    summary: 'Upload product image, seller KYC document, or dispute evidence',
  })
  @ApiQuery({
    name: 'folder',
    enum: ['products', 'kyc', 'disputes'],
    required: false,
    description: 'Target upload folder (defaults to products)',
  })
  upload(
    @UploadedFile() file: Express.Multer.File,
    @Query('folder') folder: 'products' | 'kyc' | 'disputes' = 'products',
  ) {
    return this.storageService.saveFile(file, folder);
  }

  @Get('files/:folder/:filename')
  @Public()
  @ApiOperation({ summary: 'Serve uploaded local file' })
  serveFile(
    @Param('folder') folder: string,
    @Param('filename') filename: string,
    @Res() res: Response,
  ) {
    const fullPath = this.storageService.resolveLocalFilePath(folder, filename);
    return res.sendFile(fullPath);
  }
}
