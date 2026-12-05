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
import type { UploadedFilePayload } from '../documents/document-validation.js';
import { RejectPodDto } from './dto/reject-pod.dto.js';
import { UploadPodDto } from './dto/upload-pod.dto.js';
import { PodService } from './pod.service.js';

@Controller('jobs/:jobId/pod')
export class PodController {
  constructor(private readonly podService: PodService) {}

  @Post()
  @RequirePermissions('pod.upload')
  @UseInterceptors(FileInterceptor('file'))
  uploadPod(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Body() dto: UploadPodDto,
    @UploadedFile() file: UploadedFilePayload | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.podService.uploadPod(jobId, dto, file, user.id);
  }

  @Get()
  @RequirePermissions('pod.read')
  listPods(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Query('includeRejected', new ParseBoolPipe({ optional: true })) includeRejected?: boolean,
  ) {
    return this.podService.listJobPods(jobId, includeRejected ?? false);
  }

  @Get(':podId/history')
  @RequirePermissions('pod.read')
  getHistory(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('podId', ParseUUIDPipe) podId: string,
  ) {
    return this.podService.getPodHistory(jobId, podId);
  }

  @Get(':podId/download')
  @RequirePermissions('pod.read')
  async downloadPod(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('podId', ParseUUIDPipe) podId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const fileData = await this.podService.getPodDownloadStream(jobId, podId);
    const safeDispositionName = fileData.originalFilename.replace(/["\\\r\n]/g, '_');
    res.set({
      'Content-Type': fileData.mimeType,
      'Content-Length': String(fileData.fileSizeBytes),
      'Content-Disposition': `attachment; filename="${safeDispositionName}"`,
      'X-Content-Type-Options': 'nosniff',
    });
    return new StreamableFile(fileData.stream);
  }

  @Post(':podId/verify')
  @RequirePermissions('pod.verify')
  verifyPod(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('podId', ParseUUIDPipe) podId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.podService.verifyPod(jobId, podId, user.id);
  }

  @Post(':podId/reject')
  @RequirePermissions('pod.reject')
  rejectPod(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('podId', ParseUUIDPipe) podId: string,
    @Body() dto: RejectPodDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.podService.rejectPod(jobId, podId, dto, user.id);
  }
}
