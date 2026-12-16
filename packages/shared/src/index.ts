export * from './permissions';
export * from './navigation';
export interface SessionUser {
  id: string; email: string; fullName: string; isPlatformAdmin: boolean; isDemo: boolean; mustChangePassword?: boolean;
  institution: { id: string; name: string; isDemo: boolean } | null;
  memberships: { institutionId: string; institutionName: string; roleCode: string; roleName: string; branchId: string | null; branchName: string | null }[];
  permissions: string[];
}
