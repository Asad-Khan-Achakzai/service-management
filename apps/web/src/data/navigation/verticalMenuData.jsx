/**
 * Product navigation skeleton (plan section 9).
 *
 * P0: a placeholder menu using the theme's menu-item shape so the dashboard renders with
 * product sections. Unbuilt destinations point to `/home` for now. P1 replaces this with
 * a permission-filtered menu whose items appear only when the signed-in user holds the
 * permission the matching API route requires.
 */
const verticalMenuData = () => [
  {
    label: 'Dashboard',
    href: '/home',
    icon: 'tabler-layout-dashboard'
  },
  {
    label: 'Live Map',
    href: '/home',
    icon: 'tabler-map-pin'
  },
  {
    label: 'Operations',
    icon: 'tabler-tools',
    children: [
      { label: 'Services', href: '/home' },
      { label: 'Dispatch Board', href: '/home' },
      { label: 'Service Types', href: '/home' },
      { label: 'Customers', href: '/home' }
    ]
  },
  {
    label: 'Workforce',
    icon: 'tabler-users',
    children: [
      { label: 'Employees', href: '/home' },
      { label: 'Drivers', href: '/home' },
      { label: 'Attendance', href: '/home' },
      { label: 'Schedules', href: '/home' }
    ]
  },
  {
    label: 'Finance',
    icon: 'tabler-cash',
    children: [
      { label: 'Financial Dashboard', href: '/home' },
      { label: 'Accounts', href: '/home' },
      { label: 'Payments & Receivables', href: '/home' },
      { label: 'Expenses', href: '/home' },
      { label: 'Driver Settlements', href: '/home' }
    ]
  },
  {
    label: 'Administration',
    icon: 'tabler-settings',
    children: [
      { label: 'Users & Permissions', href: '/home' },
      { label: 'Approvals', href: '/home' },
      { label: 'Audit Logs', href: '/home' },
      { label: 'Company Settings', href: '/home' }
    ]
  },
  {
    label: 'About',
    href: '/about',
    icon: 'tabler-info-circle'
  }
];

export default verticalMenuData;
