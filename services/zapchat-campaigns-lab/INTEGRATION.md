# Piloto de Disparos oficiais dentro do CRM

O menu atual de Disparos aponta para `/broadcasts`. O piloto usa `/disparos-oficiais` e os endpoints `campaigns-pilot/*`. A sessão e o cliente HTTP do CRM são reaproveitados. As liberações do piloto são definidas por uma empresa e uma lista de IDs de usuários.

## Encaixe na branch de homologação

- Copie `campaigns-pilot.controller.ts` e `campaigns-pilot.module.ts` para `apps/api/src/modules/campaigns-pilot/`. Importe `CampaignsPilotModule` no `AppModule`. As guardas globais do CRM autenticam o pedido e o controlador verifica a empresa e o usuário atuais no banco.
- Copie o hook para `apps/web/src/hooks/use-campaigns-pilot-access.ts` e a página para `apps/web/src/app/(dashboard)/disparos-oficiais/page.tsx`.
- Em `apps/web/src/components/layout/sidebar.tsx`, importe `useCampaignsPilotAccess`, chame o hook em `Sidebar` e passe o resultado como terceiro parâmetro de `useNavGroups`. Acrescente ao grupo Marketing, quando liberado, `{ icon: Megaphone, label: 'Disparos oficiais', href: '/disparos-oficiais' }`. O acesso pelo link direto continua sujeito às verificações do servidor.

## Configuração

Configure `CRM_PILOT_ENABLED=true`, `CRM_PILOT_TENANT`, `CRM_PILOT_USERS` e o mesmo `CRM_PILOT_SECRET` aleatório nos dois serviços. Em `CRM_PILOT_USERS`, separe os IDs por vírgula. No API do CRM, aponte `CRM_PILOT_INTERNAL_ORIGIN` para o serviço privado do Lab. Use um volume novo e exclusivo para os dados fictícios do piloto.

No Lab, use `META_MODE=mock` e `META_ALLOWED=false`. Mantenha a porta do Lab interna e sem rota pública. O Lab valida a assinatura de cada chamada, incluindo prazo, método, caminho, empresa e usuário. No modo piloto, login local e webhook da Meta ficam desabilitados.

Valide antes de publicar com três sessões. A conta liberada na empresa de teste deve ver o menu, enfileirar e simular o resultado. Outra conta da mesma empresa e uma conta de outra empresa devem ficar sem menu e receber recusa ao chamar a API. Confirme a saúde do CRM após a implantação. Para desativar, altere `CRM_PILOT_ENABLED` para `false` na API do CRM.

Esta entrega contém os arquivos de integração. O menu, o endpoint no CRM e a ativação da empresa ainda dependem da aplicação na branch de homologação, validação do build e publicação controlada.
