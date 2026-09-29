import { PowerShellService, num } from './powershell';
import { WindowsFirewallProfile, WindowsSecurityInfo } from './types';

/**
 * Read-only Windows security telemetry: firewall profiles, antivirus product,
 * installed hotfix count and domain membership. Nothing here modifies firewall
 * rules or security controls — disabling a firewall is BLOCKED by the risk
 * policy, never reachable through this service.
 */
export class WindowsService {
  constructor(private ps: PowerShellService) {}

  async firewallProfiles(): Promise<WindowsFirewallProfile[]> {
    const rows = await this.ps.rows(
      `Get-NetFirewallProfile | Select-Object Name,Enabled,DefaultInboundAction,DefaultOutboundAction | Sort-Object Name | ConvertTo-Csv -NoTypeInformation`
    );
    return rows.map((r) => ({
      name: r[0] ?? '',
      enabled: (r[1] ?? '').toLowerCase() === 'true',
      defaultInboundAction: r[2] ?? undefined,
      defaultOutboundAction: r[3] ?? undefined,
    }));
  }

  async firewallState(): Promise<'ON' | 'PARTIAL' | 'OFF' | 'UNKNOWN'> {
    const profiles = await this.firewallProfiles();
    if (profiles.length === 0) return 'UNKNOWN';
    const enabled = profiles.filter((p) => p.enabled).length;
    if (enabled === profiles.length) return 'ON';
    if (enabled === 0) return 'OFF';
    return 'PARTIAL';
  }

  async securityInfo(): Promise<WindowsSecurityInfo> {
    const [av, hotfix, domain] = await Promise.all([
      this.ps.run(
        `Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction SilentlyContinue | Select-Object -First 1 displayName | ConvertTo-Csv -NoTypeInformation`,
        10_000
      ),
      this.ps.run(`@($(Get-HotFix -ErrorAction SilentlyContinue)).Count`, 15_000),
      this.ps.fields('"{0}" -f (Get-CimInstance Win32_ComputerSystem).PartOfDomain'),
    ]);
    const avName = av.ok ? av.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(1)[0]?.replace(/^"|"$/g, '') : undefined;
    return {
      antivirus: avName || 'UNKNOWN',
      firewall: await this.firewallState(),
      installedHotfixes: hotfix.ok ? num(hotfix.stdout.replace(/[^\d]/g, '')) ?? 0 : 0,
      partOfDomain: domain?.[0] === 'True' ? 'domain member' : 'workgroup',
    };
  }
}