# 34 · Registro de accesos de Microsoft 365

Dos listas por tenant: **quién puede leer el buzón de otra persona** y **qué aplicaciones se conocen**. Lo
aprobado deja de abrir las alertas de acceso habitual a buzones; nada más. Pantalla: **Accesos › Accesos de
Microsoft 365**.

## Qué silencia

| Evento de Wazuh | Deja de alertar si… |
| --- | --- |
| `100533` · una persona leyó un buzón ajeno | ese par exacto persona → buzón está autorizado y vigente, y ninguna aplicación del evento está «No autorizada» |
| `100533` · una aplicación leyó un buzón sin usuario | todas las aplicaciones del evento son conocidas y la lista está al día |
| `100532` · una aplicación leyó el buzón con la sesión del dueño | igual que el anterior |

El evento se conserva en el índice y se puede buscar. Siguen alertando siempre, aunque el par y la aplicación
estén aprobados: reglas de bandeja, reenvíos, cambios de permisos, acceso masivo (`100535`, diez o más
buzones en 15 minutos), inicios de sesión de riesgo y BEC.

Ante la duda se alerta: registro caído, dato faltante, lista de aplicaciones sin leer o vieja (48 h si viene de
Graph, 30 días si viene de un archivo), acceso vencido o sin reconfirmar en 180 días.

Un límite que conviene conocer: un acceso autorizado tampoco suma a la correlación con otras alertas de la misma
persona. Si su cuenta es robada, quien avisa es el inicio de sesión de riesgo o el acceso masivo.

## Aplicaciones nuevas

- **Primera lectura completa (línea base).** Lo que ya estaba instalado queda como conocido. Revisa esa lista
  una vez: si había una aplicación maliciosa, la línea base la aprueba.
- **Después.** Una aplicación de terceros entra como «Por revisar» y genera **un** aviso (P2 si tiene permisos de
  alto riesgo, P3 si no). Las propias de Microsoft se aprueban solas, salvo las herramientas con las que
  también se roba correo: Graph Command Line Tools, Graph Explorer, Azure CLI, Azure PowerShell y Exchange
  Online PowerShell.
- **Vuelve a revisión** si gana un permiso de alto riesgo o si se elimina y se instala de nuevo.
- La auditoría también enseña: una aplicación o un acceso que no estaba en la lista aparece como pendiente. Nunca
  se aprueba por haberse visto.

«No autorizada» solo mantiene la alerta. Para cortar el acceso hay que desactivar la aplicación en Entra.

## Puesta en marcha

### 1. Permiso para leer las aplicaciones

En Entra, en el registro de aplicación del SOC, agrega estos permisos **de aplicación** de Microsoft Graph y da
consentimiento de administrador. Son de solo lectura:

- `Application.Read.All`: aplicaciones y sus permisos de aplicación.
- `DelegatedPermissionGrant.Read.All`: permisos delegados que aceptaron los usuarios.

`QAPAQ_M365_REGISTRY_SYNC=graph` (plantilla `infra/aws-poweruser/host/api.env.template`) lee el tenant cada 6
horas. Sin el consentimiento, el API arranca igual, la pantalla dice qué permiso falta y reintenta cada 30
minutos. Con `off` solo hay archivos y auditoría.

### 2. Permisos de buzón

Microsoft Graph no expone los permisos de buzón de Exchange. Los exporta un administrador de Exchange:

```powershell
Connect-ExchangeOnline
Get-EXOMailbox -ResultSize Unlimited | ForEach-Object {
  $mailbox = $_.UserPrincipalName
  Get-EXOMailboxPermission -Identity $mailbox |
    Where-Object { -not $_.Deny -and $_.User -like '*@*' } |
    Select-Object @{ n = 'mailbox'; e = { $mailbox } }, @{ n = 'user'; e = { $_.User } },
                  @{ n = 'accessrights'; e = { $_.AccessRights -join ',' } }
} | Export-Csv buzones.csv -NoTypeInformation -Encoding UTF8
```

Se usa el `UserPrincipalName` porque es el nombre del buzón que trae la auditoría. Dos casos no salen en el
archivo y aparecerán como pendientes la primera vez que ocurran: permisos dados a un **grupo** y permisos sobre
una **carpeta** (p. ej. solo la bandeja).

Importa el archivo en la pantalla con «Importar archivo». Sin marcar «Toda la lista ya fue aprobada», los
accesos quedan por revisar: que exista el permiso no significa que alguien lo haya autorizado. Al marcarla se
registra quién la aprobó y por qué. Una importación no vuelve a aprobar lo revocado ni el acceso de quien
aprueba.

Para archivos de más de 900 KB, desde el nodo:

```bash
docker exec -i "$(docker ps -qf name=-api-1)" /nodejs/bin/node dist/m365-registry/cli.js delegations \
  --approver jefatura@empresa.example --reason "Lista revisada en comité" < buzones.csv
```

Sin `--approver` quedan pendientes. El comando solo imprime conteos.

### 3. Aplicaciones desde un archivo (solo si no se puede dar el permiso de Graph)

`cli.js applications < aplicaciones.json`, o la misma pantalla. Debe ser la **lista completa** del tenant: lo que
falte se marca como retirado, y un archivo sin aplicaciones de Microsoft se rechaza. Columnas: `appId`,
`servicePrincipalId`, `displayName`, `publisher`, `ownerTenantId`, `enabled` y `permissions`
(`graph:Mail.Read:application`, separados por comas). Sin la columna `permissions`, la primera lectura por Graph
pedirá revisar cada aplicación con permisos de alto riesgo.

Los archivos contienen direcciones reales: no se suben al repositorio y se borran al terminar.

## Permisos, API y datos

- `m365.registry.read`: Analista, Líder, Auditor y Administrador. `m365.registry.manage`: solo Administrador de
  plataforma.
- `GET /api/m365-registry`; `POST …/applications/decision`, `…/delegations/decision`, `…/import`, `…/sync`. Las
  escrituras exigen CSRF, sesión reciente y, en las decisiones, la revisión vigente. Todo queda en auditoría
  (`m365.*`).
- Tablas `m365_applications`, `m365_mailbox_delegations` y `m365_registry_state` (migración
  `20261215120000_m365_access_registry`). El API no puede borrar filas.
- Código: `apps/api/src/m365-registry/`.

Para apagar todo el silenciamiento sin desplegar: marca «No autorizar» en las aplicaciones y revoca los accesos.
Con `QAPAQ_M365_REGISTRY_SYNC=off`, las aplicaciones vuelven a alertar a las 48 horas.
