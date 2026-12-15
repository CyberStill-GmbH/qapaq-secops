# Marcas de terceros: logotipos de proveedores integrados

Estos archivos identifican **servicios de terceros integrados con QAPAQ SecOps** (uso nominativo:
la tarjeta, la fila o el título muestran qué proveedor originó el dato). No implican patrocinio,
aval ni relación comercial. Cada marca pertenece a su titular. Se muestran sin recortar, girar
ni deformar, y siempre con el nombre completo del servicio al lado.

| Archivo | Marca / titular | Origen (descargado el 2026-11-08) | Condiciones |
| --- | --- | --- | --- |
| `microsoft-entra-id.svg`, `microsoft-entra-id-on-dark.svg` | Microsoft Entra ID, Microsoft Corporation | Kit oficial «Microsoft Entra architecture icons - Oct 2023» (https://learn.microsoft.com/entra/architecture/architecture-icons): `Microsoft Entra ID color icon.svg` y `Microsoft Entra ID BW icon.svg` (este último solo recoloreado a blanco) | Microsoft Terms of Use incluidos en el kit: solo para representar el producto Microsoft, con su nombre completo cerca, sin modificar la forma. Simple Icons no publica marcas de Microsoft |
| `aws.svg`, `aws-on-dark.svg` | Amazon Web Services, AWS y el logotipo «smile», Amazon.com, Inc. o sus filiales | AWS Architecture Icons, paquete `Icon-package_07312026` (https://aws.amazon.com/architecture/icons/): `Architecture-Group-Icons/AWS-Cloud-logo_32.svg` y `_Dark.svg`, sin cambios de forma | Condiciones del paquete de iconos de AWS: identificar servicios de AWS en diagramas/documentación. Simple Icons no publica la marca de AWS |
| `wazuh.svg`, `wazuh-on-dark.svg` | Wazuh®, Wazuh, Inc. | `wazuh/wazuh-dashboard` tag `v4.14.8`, `src/core/server/core_app/assets/logos/wazuh_mark.svg` (solo se limpió el SVG; la variante oscura invierte la «W» a blanco y conserva el punto `#007AFF`) | Código GPLv2; la marca es de Wazuh, Inc. Simple Icons no publica la marca de Wazuh |

## Marcas textuales neutras (sin logotipo del proveedor)

`cato.svg`, `cato-on-dark.svg`, `sophos.svg` y `sophos-on-dark.svg` **no son logotipos** de Cato
Networks ni de Sophos: son marcas textuales neutras dibujadas por QAPAQ (el nombre en tipografía
del sistema dentro de un marco gris o blanco), sin colores, formas ni tipografías de esas marcas.
Solo identifican el origen del dato junto al nombre completo del servicio. Cato Networks® es marca
de Cato Networks Ltd.; Sophos® es marca de Sophos Ltd. Si se incorpora el logotipo oficial, debe
salir del kit de prensa del titular y registrarse en la tabla anterior.

Variantes `*-on-dark.svg`: monocromo blanco (o la variante oficial para fondo oscuro de AWS)
para superficies oscuras donde el color oficial no tiene contraste suficiente. En la interfaz los
logotipos en color se muestran sobre una placa blanca, así conservan los colores oficiales en
el tema claro y en el oscuro.

Se sirven en `/ui/qapaq/vendors/<archivo>` (ver `assets/targets.tsv`).
