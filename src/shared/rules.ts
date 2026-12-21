import { engine, type EngineId } from './catalog'
import type { Config } from './messages'
import {
  matchingRule,
  normalizeDomain,
  normalizePath,
  ruleKey,
  type Rule,
  type Settings,
} from './settings'

export function upsertRule(rules: Rule[], next: Rule, replaceKey?: string): Rule[] {
  const key = ruleKey(next)
  return [
    next,
    ...rules.filter((r) => {
      const existing = ruleKey(r)
      return existing !== key && (!replaceKey || existing !== replaceKey)
    }),
  ]
}

/**
 * Update or create a site rule for the current host/path.
 * When the matched rule is a wildcard domain (e.g. `*.example.org`), clone it into
 * an exact-host rule for `host` so sibling subdomains are never mutated.
 */
export function mutateSiteRule(
  rules: Rule[],
  host: string,
  pathname = '/',
  patch: Partial<Rule> = {},
): { rules: Rule[]; rule: Rule } {
  const domain = normalizeDomain(host)
  if (!domain) return { rules, rule: { domain: '', action: 'manual', ...patch } }
  const matched = matchingRule(rules, domain, pathname)
  const isWildcard = !!matched?.domain.startsWith('*.')
  const base: Rule = matched
    ? { ...matched, domain: isWildcard ? domain : matched.domain }
    : { domain, action: 'manual' }
  const path =
    patch.path !== undefined
      ? normalizePath(patch.path)
      : base.path
        ? normalizePath(base.path)
        : undefined
  const next: Rule = {
    ...base,
    ...patch,
    domain,
    path,
  }
  const replaceKey = matched && !isWildcard ? ruleKey(matched) : undefined
  return { rules: upsertRule(rules, next, replaceKey), rule: next }
}

export function effectiveForPage(settings: Settings, host: string, pathname = '/') {
  const rule = host ? matchingRule(settings.rules, host, pathname) : undefined
  const effective: Settings = {
    ...settings,
    provider: rule?.provider ?? settings.provider,
    mode: rule?.mode ?? settings.mode,
    scope: rule?.scope ?? settings.scope,
    target: rule?.target ?? settings.target,
    style: rule?.style ?? settings.style,
  }
  return { settings: effective, rule, blocked: rule?.action === 'never' }
}

export function isProviderApproved(config: Config, provider: EngineId): boolean {
  if (provider === 'native') return true
  if (config.approvedProviders) return config.approvedProviders.includes(provider)
  return config.approved
}

export function isProviderConfigured(config: Config, provider: EngineId): boolean {
  const def = engine(provider)
  if (!def.free && !config.configured.includes(provider)) return false
  if (def.custom && !config.settings.profiles[provider]) return false
  return true
}
