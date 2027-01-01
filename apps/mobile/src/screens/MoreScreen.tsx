import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text } from 'react-native';
import { Bell, Briefcase, Calendar, ClipboardList, History, Home, LogOut, Map, Receipt, ShieldCheck, Smartphone } from 'lucide-react-native';
import { api } from '../api';
import { keys } from '../query';
import { hasPermission, identityLabel } from '../role';
import { confirmExplicitLocalDelete } from '../offline/purge';
import { useSession } from '../session';
import { colors, type } from '../theme';
import { Card, Header, MenuRow, MoneyText, Screen, SectionHeader } from '../ui';
import { EmployeePhotoEditor, EmployeeAvatar } from '../EmployeeAvatar';

export function MoreScreen({ driver }: { driver?: boolean }) {
  const session = useSession();
  const account = useQuery({
    queryKey: keys.driverAccount,
    enabled: Boolean(driver && session.workspace?.hasDriverProfile),
    queryFn: async () => (await api<{ companyOwesMinor: number; driverOwesMinor: number; netMinor: number }>('/driver/account')).data
  });
  const vehicle = useQuery({
    queryKey: ['driver-vehicle'],
    enabled: Boolean(driver && session.workspace?.hasDriverProfile),
    queryFn: async () => (await api<{ id: string; name: string; registration: string; photoAttachmentId?: string | null } | null>('/driver/vehicle')).data
  });
  const showMyJobs = Boolean(session.workspace?.hasDriverProfile && session.workspace.surfaces.includes('operations') && !driver);
  const showOperations = Boolean(driver && session.workspace?.surfaces.includes('operations'));

  return (
    <Screen>
      <Header title="More" subtitle={session.workspace?.user.email ?? undefined} />
      <Card>
        {session.workspace?.employeeId ? (
          <EmployeePhotoEditor
            name={session.workspace.user.name}
            photoAttachmentId={session.workspace.photoAttachmentId}
            canEdit
            onChanged={() => session.refreshWorkspace()}
          />
        ) : (
          <Text style={type.section}>{session.workspace?.user.name}</Text>
        )}
        <Text style={type.meta}>{identityLabel(session.workspace)}</Text>
        <Text style={type.meta}>{session.workspace?.user.email}</Text>
        <Text style={type.meta}>{session.workspace?.currency ? `Currency ${session.workspace.currency}` : 'Currency is not set for this company'}</Text>
      </Card>
      {driver && vehicle.data ? (
        <Card>
          <Text style={type.section}>Assigned vehicle</Text>
          <EmployeeAvatar name={vehicle.data.registration} photoAttachmentId={vehicle.data.photoAttachmentId} size={56} />
          <Text style={type.body}>{vehicle.data.name} · {vehicle.data.registration}</Text>
        </Card>
      ) : null}
      {driver && account.data ? (
        <Card>
          <Text style={type.section}>Account</Text>
          <MoneyText label="Company owes" minor={account.data.companyOwesMinor} money={session.money} />
          <MoneyText label="You owe" minor={account.data.driverOwesMinor} money={session.money} />
          <MoneyText label="Net" minor={account.data.netMinor} money={session.money} />
        </Card>
      ) : null}
      <SectionHeader title="Work" />
      <Card>
        <MenuRow title="Notifications" icon={<Bell size={20} color={colors.primary} />} onPress={() => router.push('/notifications')} />
        <MenuRow title="Notification settings" icon={<Bell size={20} color={colors.primary} />} onPress={() => router.push('/notification-settings')} />
        {driver ? <MenuRow title="Alert setup" icon={<Bell size={20} color={colors.primary} />} onPress={() => router.push('/alert-setup')} /> : null}
        {driver ? <MenuRow title="Job history" icon={<History size={20} color={colors.primary} />} onPress={() => router.push('/history')} /> : null}
        {driver || session.workspace?.hasDriverProfile ? <MenuRow title="Request leave" icon={<Calendar size={20} color={colors.primary} />} onPress={() => router.push('/leave')} /> : null}
        {driver || session.workspace?.hasDriverProfile ? <MenuRow title="My attendance" icon={<ClipboardList size={20} color={colors.primary} />} onPress={() => router.push('/attendance-history')} /> : null}
        {showMyJobs ? <MenuRow title="My jobs" icon={<Briefcase size={20} color={colors.primary} />} onPress={() => router.replace('/(driver)/jobs')} /> : null}
        {showOperations ? <MenuRow title="Operations" icon={<Home size={20} color={colors.primary} />} onPress={() => router.replace('/(manager)')} /> : null}
        {hasPermission(session.workspace, 'tracking.view') ? <MenuRow title="Live map" icon={<Map size={20} color={colors.primary} />} onPress={() => router.push('/map')} /> : null}
        {hasPermission(session.workspace, 'expenses.create') ? <MenuRow title="Expenses" icon={<Receipt size={20} color={colors.primary} />} onPress={() => router.push('/expenses')} /> : null}
        {session.workspace?.surfaces.includes('operations') ? <MenuRow title="Approvals" icon={<ShieldCheck size={20} color={colors.primary} />} onPress={() => router.push('/approvals')} /> : null}
        {hasPermission(session.workspace, 'attendance.view') ? <MenuRow title="Attendance" icon={<ClipboardList size={20} color={colors.primary} />} onPress={() => router.push('/attendance')} /> : null}
        {hasPermission(session.workspace, 'attendance.view') || hasPermission(session.workspace, 'attendance.decide') ? <MenuRow title="Attendance approvals" icon={<ClipboardList size={20} color={colors.primary} />} onPress={() => router.push('/attendance-approvals')} /> : null}
        {hasPermission(session.workspace, 'finance.reports.view') ? <MenuRow title="Finance" icon={<Receipt size={20} color={colors.primary} />} onPress={() => router.push('/finance')} /> : null}
      </Card>
      <SectionHeader title="Security" />
      <Card>
        <MenuRow title="Devices" icon={<Smartphone size={20} color={colors.primary} />} onPress={() => router.push('/devices')} />
      </Card>
      <SectionHeader title="Session" />
      <Card>
        <MenuRow title="Sign out" icon={<LogOut size={20} color={colors.danger} />} tone="danger" chevron={false} onPress={() => session.logout()} />
        <MenuRow title="Delete local data" tone="danger" chevron={false} onPress={() => { confirmExplicitLocalDelete().catch(() => undefined); }} />
      </Card>
    </Screen>
  );
}
