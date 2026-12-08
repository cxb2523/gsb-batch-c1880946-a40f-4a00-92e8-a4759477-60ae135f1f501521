import type { Prisma } from '@prisma/client';

import { forbidden } from '../../shared/http.js';
import { visibleDepartments } from '../../shared/visibility.js';
import type { Principal } from '../auth/identity.js';

export const aiOperator = (actor: Principal) =>
  actor.admin || actor.user.roles.includes('publisher');
export function requireAiOperator(actor: Principal) {
  if (!aiOperator(actor)) throw forbidden();
}

export function workflowScope(actor: Principal): Prisma.AIWorkflowWhereInput {
  return {
    deletedAt: null,
    OR: [
      { createdById: actor.user.id },
      { visibility: 'PUBLIC' },
      { visibility: 'DEPARTMENT', department: visibleDepartments(actor) },
    ],
  };
}

export function jobScope(actor: Principal): Prisma.AIGenerationJobWhereInput {
  if (actor.admin) return {};
  if (actor.user.roles.includes('department_lead')) {
    return { OR: [{ createdById: actor.user.id }, { department: visibleDepartments(actor) }] };
  }
  return { createdById: actor.user.id };
}
