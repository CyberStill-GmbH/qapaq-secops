#!/usr/bin/env bash
# QAPAQ SecOps — aplica wazuh/office365 (módulo office365 de Wazuh + reglas 100502-100530) en el
# manager Docker (wazuh-docker single-node) y persiste ossec.conf en el montaje del host.
#
#   sudo bash wazuh/office365/apply-office365-docker.sh
#
# Secretos: /opt/qapaq/secrets/collectors/entra-{tenant-id,client-id,client-secret} (0600), creados
# por wazuh/provider-ingestion/install-qapaq-collectors.sh desde services.env (TENANT_ID, CLIENT_ID,
# CLIENT_SECRET). Requiere en la app Entra el permiso de aplicación Office 365 Management APIs
# ActivityFeed.Read con consentimiento de administrador; sin él el módulo arranca pero la API
# responde 401 (AF10001) y no hay eventos. Antes de aplicar se comprueba y se informa.
#
# Backfill de historia (opcional): QAPAQ_O365_BACKFILL=1 siembra, una sola vez por tenant, el estado
# del módulo office365 en el contenedor con un último escaneo de hace ~7 días (lo máximo que retiene
# la Management Activity API, menos 2 h de margen), para que al reiniciar descargue la historia.
# La marca ${QAPAQ_STATE_DIR:-/opt/qapaq/state}/office365-backfill-<tenant>.done evita repetirlo
# (y duplicar alertas) en ejecuciones posteriores. QAPAQ_O365_BACKFILL=force lo repite a propósito.
set -Eeuo pipefail
umask 077
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
M="${QAPAQ_WAZUH_CONTAINER:-qapaq-wazuh.manager-1}"
CS="${QAPAQ_SECRETS:-/opt/qapaq/secrets}/collectors"
STATE="${QAPAQ_STATE_DIR:-/opt/qapaq/state}"
BACKFILL="${QAPAQ_O365_BACKFILL:-0}"
log() { printf '[qapaq-office365] %s\n' "$*"; }
[[ $(id -u) -eq 0 ]] || { echo 'ejecutar como root' >&2; exit 1; }
for f in entra-tenant-id entra-client-id entra-client-secret; do
  [[ -s $CS/$f ]] || { echo "falta $CS/$f" >&2; exit 1; }
done
case "$BACKFILL" in 0 | 1 | force) ;; *) echo 'QAPAQ_O365_BACKFILL debe ser 0, 1 o force' >&2; exit 1 ;; esac

tenant="$(tr -d '\r\n' <"$CS/entra-tenant-id")"; tenant="${tenant,,}"
marker="$STATE/office365-backfill-${tenant}.done"
since=''
if [[ $BACKFILL == force || ($BACKFILL == 1 && ! -f $marker) ]]; then
  since=$(( $(date -u +%s) - 7 * 86400 + 2 * 3600 ))
  log "backfill: se sembrará el estado del módulo desde $(date -u -d "@$since" +%Y-%m-%dT%H:%M:%SZ)"
elif [[ $BACKFILL == 1 ]]; then
  log "backfill: ya hecho para este tenant ($(cat "$marker" 2>/dev/null || echo 'sin fecha')); no se toca el estado"
fi

# Diagnóstico sin imprimir secretos: roles del token de manage.office.com y estado de la API.
python3 -I "$HERE/check_entra_app.py" --secrets "$CS" || log 'AVISO: la app no tiene ActivityFeed.Read; el módulo quedará configurado pero sin datos hasta concederlo'

stage="$(mktemp -d)"; trap 'rm -rf "$stage"' EXIT
cp -r "$HERE" "$stage/office365"
find "$stage/office365" -type f -exec sed -i 's/\r$//' {} +
tr -d '\r\n' <"$CS/entra-client-secret" >"$stage/client-secret"
docker cp "$stage/office365" "$M:/tmp/qapaq-office365"
docker cp "$stage/client-secret" "$M:/tmp/qapaq-o365-secret"
docker exec -u 0 \
  -e QAPAQ_O365_TENANT_ID="$tenant" \
  -e QAPAQ_O365_BACKFILL_SINCE="$since" \
  -e QAPAQ_O365_CLIENT_ID="$(tr -d '\r\n' <"$CS/entra-client-id")" \
  -e QAPAQ_O365_SECRET_SOURCE=file:/tmp/qapaq-o365-secret \
  "$M" bash -c 'chmod 600 /tmp/qapaq-o365-secret
    command -v python3 >/dev/null || ln -sf /var/ossec/framework/python/bin/python3 /usr/local/bin/python3
    rc=0; bash /tmp/qapaq-office365/apply-office365.sh || rc=$?
    rm -rf /tmp/qapaq-office365 /tmp/qapaq-o365-secret; exit $rc'
HOSTCONF="$(docker inspect "$M" --format '{{range .Mounts}}{{if eq .Destination "/wazuh-config-mount/etc/ossec.conf"}}{{.Source}}{{end}}{{end}}')"
if [[ -n $HOSTCONF && -f $HOSTCONF ]]; then
  cp -p "$HOSTCONF" "${HOSTCONF}.qapaq-bak-$(date -u +%Y%m%dT%H%M%SZ)"
  docker cp "$M:/var/ossec/etc/ossec.conf" "$stage/persist.conf"
  cat "$stage/persist.conf" >"$HOSTCONF"
  log 'ossec.conf persistido en el montaje del host'
fi
if [[ -n $since ]]; then
  install -d -m 0700 "$STATE"
  date -u +%Y-%m-%dT%H:%M:%SZ >"$marker"
  log "backfill: estado sembrado; marca $marker (QAPAQ_O365_BACKFILL=force para repetir)"
fi
