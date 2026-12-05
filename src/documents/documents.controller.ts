import {
  Body,
  Controller,
  Get,
  Param,
  ParseBoolPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import type { UploadedFilePayload } from './document-validation.js';
import { DocumentsService } from './documents.service.js';
import { RejectDocumentVersionDto } from './dto/reject-document-version.dto.js';
import { UploadDocumentDto } from './dto/upload-document.dto.js';

@Controller('jobs/:jobId/documents')
export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  @Post()
  @RequirePermissions('documents.upload')
  @UseInterceptors(FileInterceptor('file'))
  uploadDocument(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() dto: UploadDocumentDto,
    @UploadedFile() file: UploadedFilePayload | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentsService.uploadDocument(jobId, dto, file, user.id);
  }

  @Post(':documentId/versions')
  @RequirePermissions('documents.version_create')
  @UseInterceptors(FileInterceptor('file'))
  createVersion(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @UploadedFile() file: UploadedFilePayload | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentsService.createDocumentVersion(jobId, documentId, file, user.id);
  }

  @Get()
  @RequirePermissions('documents.read')
  listDocuments(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Query('includeArchived', new ParseBoolPipe({ optional: true })) includeArchived?: boolean,
  ) {
    return this.documentsService.listJobDocuments(jobId, includeArchived ?? false);
  }

  @Get(':documentId')
  @RequirePermissions('documents.read')
  getDocument(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ) {
    return this.documentsService.getJobDocument(jobId, documentId);
  }

  @Get(':documentId/versions')
  @RequirePermissions('documents.version_read')
  listVersions(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
  ) {
    return this.documentsService.listDocumentVersions(jobId, documentId);
  }

  @Get(':documentId/versions/:versionId/download')
  @RequirePermissions('documents.version_read')
  async downloadVersion(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const fileData = await this.documentsService.getVersionDownloadStream(
      jobId,
      documentId,
      versionId,
    );
    const safeDispositionName = fileData.originalFilename.replace(/["\\\r\n]/g, '_');
    res.set({
      'Content-Type': fileData.mimeType,
      'Content-Length': String(fileData.fileSizeBytes),
      'Content-Disposition': `attachment; filename="${safeDispositionName}"`,
      'X-Content-Type-Options': 'nosniff',
    });
    return new StreamableFile(fileData.stream);
  }

  @Post(':documentId/versions/:versionId/verify')
  @RequirePermissions('documents.verify')
  verifyVersion(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentsService.verifyVersion(jobId, documentId, versionId, user.id);
  }

  @Post(':documentId/versions/:versionId/reject')
  @RequirePermissions('documents.reject')
  rejectVersion(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() dto: RejectDocumentVersionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentsService.rejectVersion(jobId, documentId, versionId, dto, user.id);
  }

  @Post(':documentId/archive')
  @RequirePermissions('documents.archive')
  archiveDocument(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentsService.archiveDocument(jobId, documentId, user.id);
  }
}
