import { apiBaseUrl } from './oauth.js';

export async function graphql<T>(
  documentId: string,
  variables: Record<string, unknown>,
  secretKey: string,
  tolerateUserErrors = false,
): Promise<T> {
  const response = await fetch(`${apiBaseUrl()}/graphql`, {
    body: JSON.stringify({ documentId, variables }),
    headers: {
      'Content-Type': 'application/json',
      'X-Org-Api-Key': secretKey,
    },
    method: 'POST',
  });

  if (!response.ok) {
    throw new Error(await transportErrorMessage(response));
  }

  const body = (await response.json()) as {
    data?: Record<string, { userErrors?: { message: string }[] }>;
    errors?: { message: string }[];
  };

  if (body.errors?.length) {
    throw new Error(body.errors.map((error) => error.message).join('; '));
  }

  const payload = Object.values(body.data ?? {})[0];

  if (!tolerateUserErrors && payload?.userErrors?.length) {
    throw new Error(payload.userErrors.map((error) => error.message).join('; '));
  }

  return body.data as T;
}

async function transportErrorMessage(response: Response): Promise<string> {
  const fallback = `API request failed with HTTP ${response.status}.`;

  try {
    const body = (await response.json()) as {
      errors?: { extensions?: { code?: unknown }; message?: unknown }[];
    };
    const detail = body.errors
      ?.map((error) => {
        const code = error.extensions?.code;

        return typeof code === 'string'
          ? `${String(error.message)} (${code})`
          : String(error.message);
      })
      .filter(Boolean)
      .join('; ');

    return detail ? `${fallback} ${detail}` : fallback;
  } catch {
    return fallback;
  }
}
