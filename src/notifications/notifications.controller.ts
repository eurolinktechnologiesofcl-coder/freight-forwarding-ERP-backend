import {
  Body,
  Controller,
  Get,
  Param,
  ParseBoolPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { CreateNotificationTemplateDto } from './dto/create-notification-template.dto.js';
import { EnqueueCustomerNotificationDto } from './dto/enqueue-customer-notification.dto.js';
import { UpdateNotificationTemplateDto } from './dto/update-notification-template.dto.js';
import { NotificationsService } from './notifications.service.js';

@Controller('notification-templates')
export class NotificationTemplatesController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Post()
  @RequirePermissions('notifications.templates_manage')
  createTemplate(
    @Body() dto: CreateNotificationTemplateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.notificationsService.createTemplate(dto, user.id);
  }

  @Get()
  @RequirePermissions('notifications.templates_manage')
  listTemplates(
    @Query('eventType') eventType?: string,
    @Query('isActive', new ParseBoolPipe({ optional: true })) isActive?: boolean,
  ) {
    return this.notificationsService.listTemplates({ eventType, isActive });
  }

  @Patch(':templateId')
  @RequirePermissions('notifications.templates_manage')
  updateTemplate(
    @Param('templateId', ParseUUIDPipe) templateId: string,
    @Body() dto: UpdateNotificationTemplateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.notificationsService.updateTemplate(templateId, dto, user.id);
  }
}

@Controller()
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Post('notifications/enqueue')
  @RequirePermissions('notifications.send')
  enqueueNotification(
    @Body() dto: EnqueueCustomerNotificationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.notificationsService.enqueueFromDto(dto, user.id);
  }

  @Get('jobs/:jobId/notifications')
  @RequirePermissions('notifications.read')
  listJobNotifications(@Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.notificationsService.listJobNotifications(jobId);
  }

  @Get('notifications/:notificationId/attempts')
  @RequirePermissions('notifications.read')
  getAttempts(@Param('notificationId', ParseUUIDPipe) notificationId: string) {
    return this.notificationsService.getNotificationAttempts(notificationId);
  }

  @Post('notifications/:notificationId/retry')
  @RequirePermissions('notifications.retry')
  retryNotification(
    @Param('notificationId', ParseUUIDPipe) notificationId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.notificationsService.retryNotification(notificationId, user.id);
  }
}
