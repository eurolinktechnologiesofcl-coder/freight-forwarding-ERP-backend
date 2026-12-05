import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import type { ApprovalEntityType } from '@prisma/client';
import type { ApprovalTargetHandler } from './approval-target-handler.interface.js';

@Injectable()
export class ApprovalTargetHandlerRegistry {
  private readonly handlers = new Map<ApprovalEntityType, ApprovalTargetHandler>();

  register(handler: ApprovalTargetHandler): void {
    this.handlers.set(handler.entityType, handler);
  }

  getHandler(entityType: ApprovalEntityType): ApprovalTargetHandler {
    const handler = this.handlers.get(entityType);
    if (!handler) {
      throw new UnprocessableEntityException(
        `No approval target handler registered for entity type ${entityType}`,
      );
    }
    return handler;
  }
}
