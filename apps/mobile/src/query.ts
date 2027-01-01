import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 15_000,
      refetchOnWindowFocus: false
    },
    mutations: {
      retry: 0
    }
  }
});

export const keys = {
  workspace: ['workspace'] as const,
  dashboard: ['dashboard'] as const,
  services: (filters: Record<string, string | undefined>) => ['services', filters] as const,
  service: (id: string) => ['service', id] as const,
  driverJobs: (active: boolean) => ['driverJobs', active] as const,
  driverJob: (id: string) => ['driverJob', id] as const,
  notifications: ['notifications'] as const,
  catalogue: ['catalogue'] as const,
  customers: (q: string) => ['customers', q] as const,
  customer: (id: string) => ['customer', id] as const,
  employees: ['employees'] as const,
  attendance: ['attendance'] as const,
  devices: ['devices'] as const,
  driverAccount: ['driverAccount'] as const,
  recommendations: (id: string) => ['recommendations', id] as const,
  presence: ['presence'] as const,
  expenses: ['expenses'] as const,
  approvals: ['approvals'] as const,
  trialBalance: ['trialBalance'] as const,
  locations: (id: string) => ['locations', id] as const
};
