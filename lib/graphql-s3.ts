import { Constants, SERVICE_CODE_HEADER } from "@/constants/constants";
import { UserService } from "./auth/auth";
import { handleApiErrors } from "./auth/session-check";

export type S3UserDetail = {
  accessKey: string;
  id: string;
  mysabayUserId: string;
  secretKey: string;
  status: string;
  uid: string;
};

type GraphQLError = { message: string; extensions?: { code?: string } };

type S3UserDetailResponse = {
  data?: { s3_getUserDetail: S3UserDetail | null };
  errors?: GraphQLError[];
};

const GRAPHQL_ENDPOINT = Constants.GATEWAY_GQL_URL;

const GET_S3_USER_DETAIL_QUERY = `
  query getS3UserDetail {
    s3_getUserDetail {
      accessKey
      id
      mysabayUserId
      secretKey
      status
      uid
    }
  }
`;

/** Sends the stored Keycloak token, read fresh on every request. */
const gatewayHeaders = (): Record<string, string> => {
  const token = UserService.getToken();
  return {
    "Content-Type": "application/json",
    "service-code": SERVICE_CODE_HEADER,
    ...(token && { Authorization: `Bearer ${token}` }),
  };
};

/**
 * Fetch the signed-in user's S3 account from the gateway. Don't call this
 * directly from components — use `useS3UserDetail()` (lib/s3-api), which shares
 * one cached request between every caller.
 *
 * - resolves with the account, or null when the gateway says there is none
 *   (a 4xx or a GraphQL error);
 * - throws when the gateway can't answer (network failure, 5xx), so the query
 *   retries and the caller can show an error rather than "no account".
 *
 * An auth-looking failure first asks Keycloak about the token, and logs out if
 * Keycloak rejects it.
 */
export const fetchS3UserDetail = async (): Promise<S3UserDetail | null> => {
  const response = await fetch(GRAPHQL_ENDPOINT, {
    method: "POST",
    headers: gatewayHeaders(),
    body: JSON.stringify({ query: GET_S3_USER_DETAIL_QUERY }),
  });

  if (!response.ok) {
    if (response.status >= 500) {
      throw new Error(`Gateway returned HTTP ${response.status}`);
    }
    await handleApiErrors([{ statusCode: response.status }]);
    return null;
  }

  const { data, errors }: S3UserDetailResponse = await response.json();

  if (errors?.length) {
    await handleApiErrors(
      errors.map((e) => ({ code: e.extensions?.code, message: e.message }))
    );
    return null;
  }

  return data?.s3_getUserDetail ?? null;
};
