import type { PrismaService } from '../../database/prisma.service';

/**
 * Après un changement de mot de passe : coupe les connexions du compte (sauf `keepToken`, celle qui fait le changement) et les liens de
 * réinitialisation encore valables. À passer à `prisma.$transaction` avec l'écriture du mot de passe : les deux, ou rien.
 */
export function revokeLogins(prisma: PrismaService, userId: string, keepToken = '') {
  return [
    prisma.activeSession.deleteMany({ where: { userId, token: { not: keepToken } } }),
    prisma.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } }),
  ];
}

/** Pour les accès hors `JwtAuthGuard` (WebSocket, SSE), jeton déjà vérifié : session non coupée, compte valable, rôle ACTUEL ADMIN ou SUPPORT. */
export async function isStaffSession(prisma: PrismaService, token: string): Promise<boolean> {
  const session = await prisma.activeSession.findUnique({ where: { token }, include: { user: true } });
  const user = session?.user;
  if (!user?.isActive || (user.expiresAt && user.expiresAt < new Date())) return false;
  return user.role === 'ADMIN' || user.role === 'SUPPORT';
}
