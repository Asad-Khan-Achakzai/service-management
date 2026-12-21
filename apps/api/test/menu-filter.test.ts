import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

type MenuItem = { label: string; href?: string; icon?: string; children?: MenuItem[] };

function loadBuildMenu(): (session: unknown) => MenuItem[] {
  const source = readFileSync(resolve(__dirname, '../../web/src/data/navigation/menu.js'), 'utf8').replace(
    'export function buildMenu',
    'function buildMenu'
  );
  const sandbox: { buildMenu?: (session: unknown) => MenuItem[] } = {};
  vm.runInNewContext(`${source}\nthis.buildMenu = buildMenu;`, sandbox);
  if (!sandbox.buildMenu) throw new Error('buildMenu was not loaded');
  return sandbox.buildMenu;
}

const buildMenu = loadBuildMenu();

describe('navigation permission filter', () => {
  it('shows a driver only the destinations that do not require a permission', () => {
    const menu = buildMenu({
      user: { realm: 'company' },
      permissions: []
    });
    const admin = menu.find(item => item.label === 'Administration');
    const hrefs = (admin?.children ?? []).map(item => item.href);
    expect(hrefs).toEqual(['/admin/approvals', '/admin/notifications']);
    expect(JSON.stringify(menu)).not.toContain('permission');
  });

  it('shows company administration only for the permissions the session holds', () => {
    const menu = buildMenu({
      user: { realm: 'company' },
      permissions: ['users.view', 'settings.manage']
    });
    const admin = menu.find(item => item.label === 'Administration');
    expect((admin?.children ?? []).map(item => item.href)).toEqual([
      '/admin/users',
      '/admin/approvals',
      '/admin/notifications',
      '/admin/settings'
    ]);
  });

  it('hides company pages from a platform operator and keeps platform pages behind their keys', () => {
    const menu = buildMenu({
      user: { realm: 'platform' },
      permissions: ['platform.companies']
    });
    expect(menu.map(item => item.href)).toEqual(['/platform/companies', '/about']);
  });

  it('shows company inspection pages during an approved support session', () => {
    const menu = buildMenu({
      user: { realm: 'platform' },
      support: { id: 'grant', readOnly: true },
      permissions: ['customers.manage', 'finance.reports.view', 'audit.view']
    });
    expect(menu.map(item => item.href)).toContain('/customers');
    expect(menu.map(item => item.href)).toContain('/finance');
    expect(JSON.stringify(menu)).not.toContain('/driver');
    expect(JSON.stringify(menu)).not.toContain('/platform/jobs');
  });
});
