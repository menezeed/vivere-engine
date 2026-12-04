# Pedido de autorização à Age UK Richmond upon Thames (rascunho)

**Reverificado a 04/12/2026:** a cl. 5 dos termos mantém-se igual e o robots.txt permite `/richmonduponthames/`. Não há feed nem API. A orientação da British Library recebida pelo PO trata dos factos em direito de autor e não afasta a cl. 5 (contratual). O dataset de curadoria regista a Age UK como `blocked_terms`; com a resposta, mudar para `written_consent` e preencher `reuse_reference`. Ver `ESTABILIZACAO-RICHMOND-2026-12-04.md` §3.

**Estado:** rascunho para o PO. **Não foi enviado.** Nenhuma recolha da Age UK foi feita depois da investigação de 26/11/2026, e nenhuma é feita até haver resposta escrita.

## Porquê
- Os termos de utilização do site da Age UK (cl. 5) proíbem "reproduction, storage, modification, distribution" sem consentimento escrito prévio; a cl. 8 exige licença.
- Por isso não há colector. O pedido abaixo descreve o uso mínimo pretendido, para que a Age UK possa autorizar, limitar ou recusar.

## Antes de enviar (acções do PO)
1. Contacto oficial da organização (página "Contact us", lida a 26/11/2026, só dados institucionais): **info@ageukrichmond.org.uk**, 020 8878 3625, The White House Community Centre, 45 The Avenue, Hampton, TW12 3RN. Charity n.º 1084211 e company n.º 4116911, tal como indicados na página; o registo da Charity Commission não foi confirmado (HTTP 403). A página não indica um endereço específico para autorizações; usar o e-mail geral.
2. Preencher os campos entre `[ ]`: remetente, organização, contacto de resposta.
3. Decidir se o pedido cobre também os horários publicados em imagem (hoje não legíveis por máquina).
4. Guardar a resposta junto deste documento. Sem resposta, a Age UK fica só com curadoria manual de factos (título, dia, hora, local e link) e decisão jurídica do PO.

## Texto proposto (inglês)

> **Subject:** Request for permission to list Age UK Richmond activities (with links back to your site)
>
> Dear Age UK Richmond upon Thames team,
>
> I am writing on behalf of [organisation], which is developing Vivere, a free guide that helps people aged 60+ find local activities. We are running a small, non-public pilot for the London Borough of Richmond upon Thames.
>
> Your website lists many activities that would be valuable for older residents. Your terms of use ask for written consent before content is reproduced or stored, so we are asking for that consent before we use any of it.
>
> **What we would like to do:**
> - list the basic facts of your public activities: name, day and time, venue, cost if published, and who the activity is for;
> - always link each listing to the original page on your website, and name Age UK Richmond upon Thames as the organiser;
> - not copy your descriptions, images or logos, and not store any names, e-mail addresses or phone numbers of staff or volunteers;
> - check your pages no more than once a week, following your robots.txt, and remove or correct any listing on request.
>
> **What we would not do:** sell or share the data, present ourselves as Age UK, or take bookings on your behalf.
>
> We would be grateful if you could tell us whether this is acceptable, and whether you would prefer to send us your activity programme directly (for example as a spreadsheet or calendar feed). If you would rather we did not list your activities, we will respect that.
>
> Kind regards,
> [name], [role]
> [organisation] — [reply e-mail]

## Depois da resposta
- **Autoriza:** registar a fonte (seed só em staging), preview/dry-run como na FiSH, sem guardar texto livre nem contactos.
- **Autoriza com limites:** ajustar o âmbito (ex.: só ligação, sem horários) e documentar aqui.
- **Recusa ou sem resposta:** sem colector; no máximo curadoria manual com decisão jurídica do PO.

## Outras fontes com a mesma restrição (rascunhos a adaptar)

O texto acima serve de base também para estas fontes; muda só o nome da organização e o âmbito.

- **Ruils Independent Living.**
  - A "Website User Policy" (https://ruils.co.uk/website-policy/) diz: "Commercial use or publication of all or any item displayed is strictly prohibited without prior written authorisation from Ruils."
  - Pedir autorização para listar só os factos (nome do grupo, dia, hora, local, link).
  - Não se guardou nenhum conteúdo dos grupos.
- **Richmond Council (richmond.gov.uk).**
  - Os termos (17/06/2026) dizem: "solely for your own personal and non commercial use", e nada pode ser copiado sem autorização prévia.
  - A licença OGL só cobre os datasets do DataRich (estatísticas e mapas), não os eventos.
  - Pedir autorização para reutilizar as listagens (bibliotecas e directório "Cost of Living"), ou um export dos dados.
