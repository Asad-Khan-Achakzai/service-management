/**
 * Permission-filtered navigation (plan section 9).
 * Items appear only when the signed-in user holds the permission the API route requires.
 * Later phases add their own entries here; unfinished areas are not linked.
 */
export function buildMenu(session) {
  const permissions = new Set(session?.permissions || [])
  const realm = session?.user?.realm
  const allow = item => {
    if (!item.permission) return true
    const keys = Array.isArray(item.permission) ? item.permission : [item.permission]
    return keys.some(key => permissions.has(key))
  }
  const presentable = item => ({
    label: item.label,
    ...(item.href ? { href: item.href } : {}),
    ...(item.icon ? { icon: item.icon } : {}),
    ...(item.children ? { children: item.children } : {})
  })
  const filter = items =>
    items
      .filter(allow)
      .map(item => (item.children ? { ...item, children: filter(item.children) } : item))
      .filter(item => !item.children || item.children.length > 0)
      .map(presentable)

  if (session?.support) {
    return filter(companyMenu().filter(item => item.href !== '/driver'))
  }

  if (realm === 'platform') {
    return filter([
      { label: 'Companies', href: '/platform/companies', icon: 'tabler-building', permission: 'platform.companies' },
      { label: 'Platform users', href: '/platform/users', icon: 'tabler-users', permission: 'platform.users' },
      { label: 'Support requests', href: '/platform/support', icon: 'tabler-lifebuoy', permission: 'platform.support' },
      { label: 'Background jobs', href: '/platform/jobs', icon: 'tabler-stack-2', permission: 'platform.jobs' },
      { label: 'About', href: '/about', icon: 'tabler-info-circle' }
    ])
  }

  return filter(companyMenu())
}

function companyMenu() {
  return [
    { label: 'Dashboard', href: '/home', icon: 'tabler-layout-dashboard' },
    { label: 'Services', href: '/services', icon: 'tabler-tool', permission: ['services.view', 'services.create'] },
    { label: 'Dispatch', href: '/dispatch', icon: 'tabler-route', permission: 'dispatch.assign' },
    { label: 'My jobs', href: '/driver', icon: 'tabler-steering-wheel' },
    { label: 'Customers', href: '/customers', icon: 'tabler-address-book', permission: 'customers.manage' },
    { label: 'Catalogue', href: '/catalogue', icon: 'tabler-list-details', permission: 'catalogue.manage' },
    { label: 'People', href: '/people', icon: 'tabler-users', permission: 'employees.manage' },
    { label: 'Attendance', href: '/attendance', icon: 'tabler-clock', permission: 'attendance.view' },
    { label: 'Shifts', href: '/shifts', icon: 'tabler-calendar-time', permission: ['attendance.view', 'schedules.manage', 'employees.manage'] },
    { label: 'Live drivers', href: '/presence', icon: 'tabler-map-pin', permission: 'tracking.view' },
    { label: 'Fleet', href: '/fleet', icon: 'tabler-truck', permission: 'fleet.manage' },
    { label: 'Finance', href: '/finance', icon: 'tabler-report-money', permission: 'finance.reports.view' },
    { label: 'Expenses', href: '/expenses', icon: 'tabler-receipt', permission: 'expenses.create' },
    { label: 'Settlements', href: '/settlements', icon: 'tabler-cash', permission: 'finance.settlements.view' },
    { label: 'Partners', href: '/partners', icon: 'tabler-heart-handshake', permission: 'finance.partners.manage' },
    { label: 'Assets', href: '/assets', icon: 'tabler-box', permission: 'assets.manage' },
    {
      label: 'Administration',
      icon: 'tabler-settings',
      children: [
        { label: 'Users', href: '/admin/users', permission: 'users.view' },
        { label: 'Roles', href: '/admin/roles', permission: ['roles.view', 'roles.manage'] },
        { label: 'Approvals', href: '/admin/approvals' },
        { label: 'Support access', href: '/admin/support', permission: 'support_access.decide' },
        { label: 'Notifications', href: '/admin/notifications' },
        { label: 'Announcements', href: '/admin/announcements', permission: 'announcements.manage' },
        { label: 'Audit log', href: '/admin/audit', permission: 'audit.view' },
        { label: 'Company settings', href: '/admin/settings', permission: 'settings.manage' }
      ]
    },
    { label: 'About', href: '/about', icon: 'tabler-info-circle' }
  ]
}
