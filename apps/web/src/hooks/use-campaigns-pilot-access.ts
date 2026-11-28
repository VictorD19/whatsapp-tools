'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth.store'

export function useCampaignsPilotAccess() {
  const user = useAuthStore(state => state.user)
  const token = useAuthStore(state => state.token)
  const identity = token && user ? `${user.tenantId}:${user.id}` : null
  const [authorizedIdentity, setAuthorizedIdentity] = useState<string | null>(null)

  useEffect(() => {
    if (!identity) return
    let current = true
    api.get('campaigns-pilot/access', { retry: 0 }).json<{ data: { enabled: boolean } }>()
      .then(({ data }) => { if (current) setAuthorizedIdentity(data?.enabled ? identity : null) })
      .catch(() => { if (current) setAuthorizedIdentity(null) })
    return () => { current = false }
  }, [identity, token])

  return identity !== null && authorizedIdentity === identity
}
