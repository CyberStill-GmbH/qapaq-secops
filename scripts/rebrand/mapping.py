"""Explicit mapping, exclusions and allowlist for the B89 -> QAPAQ rebrand.

Every target name comes from commit 12da6f44, the last main with QAPAQ names and the one
the live node runs. Applying these rules to the tree adopted in 6afebbff reproduces the
12da6f44 paths and, wherever the two versions only differed in the brand, its exact bytes.

Rules are ordered: the first ones win. They are applied to file contents and to paths, so a
renamed file and the references to it always agree.
"""

# Commit that fixes the target names; files in RESTORE are copied from it byte by byte.
EVIDENCE = "12da6f44f80af9fa8bd09999713fe4acb1c8ea5e"

# Never read nor rewritten. The tool itself must keep spelling the old names.
EXCLUDE_PATHS = [
    r"^scripts/rebrand/",
    # Fingerprints of past commits: they must keep the path each file had then.
    r"^\.gitleaksignore$",
]

# Spans that contain "b89" by chance, or that identify an object by its content or history.
# They are skipped by the rewrite and by --check.
PROTECTED = [
    # npm integrity values and Go checksums.
    r"sha(?:1|256|384|512)-[A-Za-z0-9+/]{20,}={0,2}",
    r"\bh1:[A-Za-z0-9+/]{40,}=",
    # UUIDs, including the synthetic 8000-b8900000000N object ids of the local issuer.
    r"(?i)(?<![0-9a-z])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-z])",
    # Any hexadecimal run of 12 or more characters: digests, commit SHAs, UserKey values.
    r"(?i)(?<![0-9a-z])[0-9a-f]{12,}(?![0-9a-z])",
]

# (path regex, [(old, new), ...]) literal replacements applied before the generic rules.
# Only for lines where 12da6f44 does not follow the general pattern.
FILE_RULES = [
    # The live console is app.jappi.net.pe; 12da6f44 used it in exactly these places.
    (
        r"^infra/aws-poweruser/(environments/dev\.tfvars|host/shuffle\.env|variables\.tf)$",
        [("dev.security.b89.io", "app.jappi.net.pe")],
    ),
    (
        r"^infra/aws-poweruser/scripts/deploy-host\.sh$",
        [("soc@b89.io\\nhttps://dev.security.b89.io", "soc@qapaq.pe\\nhttps://app.jappi.net.pe")],
    ),
    # 12da6f44 has no custom domain in the serverless profile.
    (
        r"^infra/aws-serverless/environments/dev\.tfvars$",
        [
            ('route53_zone_name  = "security.b89.io"', 'route53_zone_name  = ""'),
            ('domain_name        = "dev.security.b89.io"', 'domain_name        = ""'),
            ("zona security.b89.io de la cuenta", "zona pendiente en la cuenta"),
        ],
    ),
    # The VM name is immutable in Azure: keep the one 12da6f44 declared.
    (
        r"^infra/azure/modules/(b89_respond|ankay)_host/main\.tf$",
        [
            (
                'computer_name                   = "b89-respond"',
                'computer_name                   = "ankay-qapaq"',
            )
        ],
    ),
    (r"^infra/wazuh/endpoint/tests/", [("WIN-LAB.b89.example", "WIN-LAB.qapaq.example")]),
    # Mascot of the assistant: 12da6f44 describes Qapaqzito, not the rabbit Remi.
    (
        r"^docs/15-(bunny|qapaqzito)-asistente\.md$",
        [
            (
                "integrado en B89 SOC, con el conejo Remi de la identidad de marca.",
                "integrado en QAPAQ SOC, representado por la Q de QAPAQ con cara (ojos y sonrisa ámbar).",
            ),
            ("Botón con Remi en la cabecera", "Botón con Qapaqzito en la cabecera"),
        ],
    ),
    # Literal B89 logo and mascot: the 12da6f44 art takes their place (see RESTORE and DROP).
    (
        r"^services/(b89|qapaq)-reports/",
        [
            ("remi.png", "qapaqzito.png"),
            ('class="remi"', 'class="mascot"'),
            (".cover .remi", ".cover .mascot"),
            ("portada con logo, Remi,", "portada con logo, Qapaqzito,"),
        ],
    ),
    (
        r"^docs/08-frontend-unificado\.md$",
        [
            (
                "![Monograma oficial B89 del formato de presentación 2026](brand/assets/logo/b89-mark-gradient.png)",
                "![Icono de la aplicación QAPAQ SecOps](../wazuh/dashboard/assets/svg/qapaq_app_icon.svg)",
            ),
            (
                "fija Satoshi Medium/Bold, la paleta oficial de siete colores, variantes de logotipo, Remi y "
                "Mundi, y la galería de ilustraciones recortadas de la presentación. El frontend solo muestra "
                "los recursos gráficos oficiales de B89.",
                "fija la paleta (negro, grises y ámbar como único acento), la tipografía del sistema, la Q de "
                "QAPAQ y sus variantes, Qapaqzito y la mascota del Analista IA. Los colores de severidad y "
                "estado no son de marca.",
            ),
            ("el conejo mantenido en `", "la Q de QAPAQ con cara (Qapaqzito), en `"),
        ],
    ),
    (
        r"^(b89-respond|ankay)/README\.md$",
        [("`python assets/tools/build-brand.py`", "`node assets/tools/build-brand.mjs --raster`")],
    ),
    (
        r"^wazuh/dashboard/README\.md$",
        [
            (
                "SVG y favicons generados por `assets/tools/build-brand.py`, animación de carga (`build-splash.py`)",
                "SVG, favicons y animación de carga generados por `assets/tools/build-brand.mjs`",
            )
        ],
    ),
    # The Ankay frontend, already in QAPAQ branding, shows the short name.
    (r"^(b89-respond|ankay)/frontend/i18n/(b89|qapaq)-i18n\.test\.mjs$", [("B89 Respond", "Ankay")]),
    # The API sorts these groups and "qapaq" goes after "invalid".
    (
        r"^apps/api/test/events\.spec\.ts$",
        [
            (
                "'b89_remittance_failed_call', 'invalid_login'",
                "'invalid_login', 'qapaq_remittance_failed_call'",
            )
        ],
    ),
    # Both logs mix QAPAQ entries with others written for the sibling product. Say it once
    # instead of keeping its name in every entry.
    (
        r"^COORDINACION-CLAUDE-CODEX\.md$",
        [
            (
                "vale como referencia del perfil heredado, no como runbook vigente.",
                "vale solo como referencia. Las entradas que no están en `12da6f44` proceden del producto "
                "hermano cuyo código adoptó `6afebbff`: los nombres se adaptaron a QAPAQ, pero los despliegues, "
                "hosts, cuentas y PR que citan son los de aquel producto.",
            )
        ],
    ),
    (
        r"^docs/22-registro-de-cambios\.md$",
        [
            (
                "Lo que otros agentes tienen en curso figura al final.",
                "Lo que otros agentes tienen en curso va al final. Las entradas que no están en `12da6f44` "
                "proceden del producto hermano cuyo código adoptó `6afebbff`: los nombres se adaptaron a QAPAQ, "
                "pero los despliegues, hosts, cuentas y PR que citan son los de aquel producto.",
            )
        ],
    ),
    # These sentences would be false once their links point to the renamed files.
    (
        r"^docs/rabbit-dlp/README\.md$",
        [
            (
                "Las referencias técnicas apuntan a la revisión examinada.",
                "Las referencias técnicas apuntan a la versión actual de cada archivo en `main`.",
            )
        ],
    ),
]

# Ordered generic rules: (regex, replacement, reason).
RULES = [
    # --- Named modules -------------------------------------------------------------------
    (r"B89(\s+(?:[#*>|]+\s+)?)Cases\b", r"Ayni\1Qapaq", "case module"),
    (r"B89_CASES\b", "AYNI", "case module, mermaid node id"),
    (r"\bb89-cases\b", "ayni-qapaq", "case module, file name"),
    # Visible name. 12da6f44 mostly wrote the short form "Ankay"; "Ankay Qapaq" is the full one.
    (r"B89(\s+(?:[#*>|]+\s+)?)Respond\b", r"Ankay\1Qapaq", "SOAR module, visible name"),
    (r"B89&nbsp;Respond\b", "Ankay&nbsp;Qapaq", "SOAR module, visible name"),
    (r"(#[^\s)\"'`>]*?)b89-respond", r"\1ankay-qapaq", "anchor of a heading with the visible name"),
    (r"\b13-b89-respond\b", "13-ankay-qapaq", "doc 13"),
    (r"\b0007-b89-respond-login-conejo\b", "0007-ankay-login-qapaq", "patch 0007"),
    (r"b89-respond-frontend", "ankay-qapaq-frontend", "image, service and container name"),
    (r"B89[-_]RESPOND", "ANKAY", "SOAR module, constants and env vars"),
    (r"B89Respond", "Ankay", "SOAR module, types"),
    (r"b89Respond", "ankay", "SOAR module, identifiers and CSS"),
    (r"b89([-_])respond", "ankay", "SOAR module, paths, hosts, resources and secrets"),
    # --- Domains -------------------------------------------------------------------------
    # 12da6f44 has no evidence for the payment hosts nor for the sibling's payment domains:
    # send them to the reserved .example TLD instead of inventing a production host.
    (r"(?i)\bb89payments\.com\b", "qapaqpayments.example", "no evidence: reserved TLD"),
    (r"(?i)\bb89payments\.io\b", "qapaqpayments-io.example", "no evidence: reserved TLD"),
    # The backslashes are the ones of hosts written inside a regex.
    (
        r"(apipayments|paymentsv2)(\\*\.)b89(\\*\.)io\b",
        r"\1\2qapaq\3example",
        "no evidence: reserved TLD",
    ),
    (r"https://security\.b89\.io\b", "https://app.jappi.net.pe", "example console URL"),
    (r"\bb89\.io\b", "qapaq.pe", "corporate domain"),
    (r"\bB89\.io\b", "QAPAQ.pe", "corporate domain, mixed case fixture"),
    (r"\bb89\.example\b", "qapaq.pe", "corporate domain in fixtures"),
    (r"(?<=%40)b89\.example\b", "qapaq.pe", "corporate domain, URL-encoded @"),
    (r"\bB89\.example\b", "QAPAQ.pe", "corporate domain, mixed case fixture"),
    (r"\bB89\.Example\b", "QAPAQ.Pe", "corporate domain, mixed case fixture"),
    # --- Sibling repository ---------------------------------------------------------------
    # Permalinks to the sibling repository: same file, in this repository.
    (
        r"github\.com/CyberStill-GmbH/b89-secops/(blob|tree)/8f12cc81[0-9a-f]*",
        r"github.com/CyberStill-GmbH/qapaq-secops/\1/main",
        "permalink with paths that only exist under the old names",
    ),
    # --- Debian revision of the dashboard package -------------------------------------------
    (r"(?<![0-9a-zA-Z])1b891(?![0-9a-zA-Z])", "1qapaq1", "4.14.8-1qapaq1"),
    # --- Case by position -----------------------------------------------------------------
    (r"(?<![A-Za-z])X-B89-", "X-Qapaq-", "HTTP headers"),
    (r"\bB89(\\*\.)Wazuh\b", r"Qapaq\1Wazuh", "Entra application role"),
    (r"B89(?=[A-Z][a-z]|[A-Z][0-9]+[a-z])", "Qapaq", "PascalCase identifier"),
    (r"(?<=[a-z][a-z])B89(?![a-z])", "Qapaq", "camelCase suffix"),
    # --- Everything else --------------------------------------------------------------------
    (r"B89", "QAPAQ", "visible name and constants"),
    (r"b89", "qapaq", "identifiers, paths, packages"),
    # --- Assistant ------------------------------------------------------------------------
    (r"BUNNY", "QAPAQZITO", "assistant, constants and env vars"),
    (r"Bunny", "Qapaqzito", "assistant, visible name and types"),
    (r"bunny", "qapaqzito", "assistant, identifiers and paths"),
]

# Files whose content must be the one of EVIDENCE, byte by byte, whatever the rules produce.
# Regexes over the EVIDENCE tree.
RESTORE = [
    # Already applied to the live database: Prisma compares the checksum of each file.
    r"^platform/database/prisma/migrations/",
    # Brand guide, logo and mascot of the reports, and the tools that generate the current art.
    # In 6afebbff these files still show the B89 logo, rabbit and palette.
    r"^docs/brand/",
    r"^services/qapaq-reports/assets/",
    r"^(ankay/frontend|wazuh/dashboard)/assets/tools/build-brand\.mjs$",
    # Art shown by that guide.
    r"^wazuh/dashboard/assets/svg/qapaq_(head_mark|qapaqzito|ai_analyst_mascot)\.svg$",
]

# Files removed because they only carry B89 art, or only generate it. Regexes over new paths.
DROP = [
    r"^docs/brand/assets/",
    r"^services/qapaq-reports/assets/remi\.png$",
    r"^ankay/frontend/assets/tools/build-brand\.py$",
    r"^wazuh/dashboard/assets/tools/build-(brand|splash)\.py$",
]

# Generators run by --finish, in order. The MITRE coverage report is not here: it needs the
# official Wazuh ruleset (qapaq_detections.py coverage --official DIR).
REGENERATE = [
    ["node", "scripts/soc-learning/generate-high-impact-rules.mjs"],
    ["node", "scripts/soc-learning/generate-rule-sources.mjs"],
    ["node", "wazuh/aws-events/tests/make-cases.mjs"],
    ["python", "services/qapaq-correlator/testdata/generate.py", "services/qapaq-correlator/testdata"],
    ["python", "wazuh/dashboard/saved-objects/build_aws_dashboard.py"],
    ["python", "wazuh/dashboard/saved-objects/build_provider_dashboards.py"],
    ["python", "wazuh/dashboard/saved-objects/detection/build_detection_dashboards.py"],
    ["python", "apps/api/scripts/generate-qapaqzito-knowledge.py"],
]

# Formatters run by --finish when the tool is in the PATH; alignment depends on name lengths.
FORMATTERS = [
    ["terraform", "fmt", "-recursive", "infra"],
    ["gofmt", "-w", "services/qapaq-correlator"],
]

# Content lines that --check accepts: (path regex, line regex, reason).
ALLOW_CONTENT = []

# Paths that --check accepts: (path regex, reason).
ALLOW_PATHS = []
