import { QueryClient, keepPreviousData } from "@tanstack/react-query";
import { ApiError } from "./api";

export function createDashboardClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        placeholderData: keepPreviousData,
        retry: (failureCount, error) => {
          if (error instanceof ApiError && error.status < 500) return false;
          return failureCount < 3;
        }
      }
    }
  });
}

export const queryClient = createDashboardClient();
