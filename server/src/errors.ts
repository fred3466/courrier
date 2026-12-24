import type { ApiErrorBody } from '@courrier/shared';

/** Erreur destinée au client : statut HTTP + code + message en français. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  toBody(): ApiErrorBody {
    return { error: { code: this.code, message: this.message, ...(this.details !== undefined ? { details: this.details } : {}) } };
  }
}

export const unauthorized = (message = 'Authentification requise.') => new ApiError(401, 'unauthorized', message);
export const forbidden = (message = 'Action non autorisée.') => new ApiError(403, 'forbidden', message);
export const notFound = (what = 'Élément') => new ApiError(404, 'not_found', `${what} introuvable.`);
export const invalid = (message: string, details?: unknown) => new ApiError(400, 'invalid', message, details);
export const conflict = (message: string) => new ApiError(409, 'conflict', message);
export const upstream = (message: string, details?: unknown) => new ApiError(502, 'upstream', message, details);
export const rateLimited = (message: string) => new ApiError(429, 'rate_limited', message);
