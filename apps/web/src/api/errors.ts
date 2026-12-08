import { errorEnvelopeSchema } from '@video/contracts';
import { isAxiosError } from 'axios';

export function apiError(error: unknown) {
  if (!isAxiosError<unknown>(error)) return undefined;
  const parsed = errorEnvelopeSchema.safeParse(error.response?.data);
  return parsed.success ? parsed.data.error : undefined;
}

export function errorMessage(error: unknown) {
  const detail = apiError(error);
  return detail
    ? `${detail.message}（请求编号 ${detail.requestId}）`
    : '无法连接服务，请稍后重试。';
}
