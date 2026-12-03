#!/usr/bin/env python3
"""Siembra el estado del módulo office365 de Wazuh para forzar un backfill único.

wazuh-modulesd guarda, por tenant y suscripción, un archivo binario
``$WAZUH_HOME/var/wodles/office365-<tenant_id>-<subscription>`` con la estructura
``wm_office365_state { time_t last_log_time; }`` (8 bytes, little-endian en x86_64/arm64).
En el primer escaneo el módulo solo continúa desde ``last_log_time`` si el archivo existe con un
valor distinto de cero y ``only_future_events`` es ``no``; sin estado arranca "desde ahora".
Por eso borrar el estado NO trae historia: hay que escribir un ``last_log_time`` antiguo.

Uso: office365_state.py <state_dir> <tenant_id> <since_epoch> <subscription> [...]
Imprime una línea por archivo escrito (nombre y fecha UTC); nunca toca secretos.
"""

from __future__ import annotations

import datetime as _dt
import os
import re
import struct
import sys

# La Management Activity API conserva el contenido ~7 días; pedir más atrás devuelve error.
MAX_LOOKBACK_SECONDS = 7 * 86400
GUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
SUBSCRIPTION = re.compile(r"^[A-Za-z0-9.]+$")


def encode(since: int) -> bytes:
    return struct.pack("<q", since)


def decode(raw: bytes) -> int:
    return struct.unpack("<q", raw[:8])[0]


def state_name(tenant_id: str, subscription: str) -> str:
    return f"office365-{tenant_id}-{subscription}"


def seed(state_dir: str, tenant_id: str, since: int, subscriptions: list[str], now: int | None = None) -> list[str]:
    tenant_id = tenant_id.lower()
    if not GUID.match(tenant_id):
        raise ValueError("tenant_id no es un GUID")
    now = int(_dt.datetime.now(_dt.timezone.utc).timestamp()) if now is None else now
    if not 0 < now - since <= MAX_LOOKBACK_SECONDS:
        raise ValueError("since debe estar en los últimos 7 días")
    names = set()
    for sub in subscriptions:
        if not SUBSCRIPTION.match(sub):
            raise ValueError(f"suscripción inválida: {sub!r}")
        names.add(state_name(tenant_id, sub))
    # Archivos ya creados por el módulo para este tenant (por si Wazuh cambia el sufijo).
    prefix = state_name(tenant_id, "")
    if os.path.isdir(state_dir):
        names.update(n for n in os.listdir(state_dir) if n.startswith(prefix))
    os.makedirs(state_dir, exist_ok=True)
    written = []
    for name in sorted(names):
        path = os.path.join(state_dir, name)
        tmp = path + ".qapaq-tmp"
        with open(tmp, "wb") as fh:
            fh.write(encode(since))
        os.chmod(tmp, 0o640)
        os.replace(tmp, path)
        written.append(name)
    return written


def main(argv: list[str]) -> int:
    if len(argv) < 5:
        print("uso: office365_state.py <state_dir> <tenant_id> <since_epoch> <subscription> [...]", file=sys.stderr)
        return 2
    state_dir, tenant_id, since_raw, *subs = argv[1:]
    since = int(since_raw)
    stamp = _dt.datetime.fromtimestamp(since, _dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    for name in seed(state_dir, tenant_id, since, subs):
        print(f"QAPAQ office365: backfill: estado {name} -> desde {stamp}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
