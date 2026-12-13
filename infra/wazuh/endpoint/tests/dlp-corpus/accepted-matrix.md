# Matriz esperado/observado del corpus RabbitDLP

Corpus `2026.12.07-1` · motor yara-x-python 1.25.0 · Windows AMD64 · 2026-12-07T16:38:02Z
Reglas `b8a0cc86bbc2` · corpus `32fb504a526a` · 43/50 casos coinciden · 7 brechas conocidas · 0 inesperados

| Regla                                | Por defecto | Casos | VP  | FN  | FP  | VN  | Inesperados | Brechas conocidas                            |
| ------------------------------------ | ----------- | ----- | --- | --- | --- | --- | ----------- | -------------------------------------------- |
| `QAPAQ_CRED_PRIVATE_KEY_PEM`         | activa      | 6     | 3   | 0   | 0   | 3   | —           | —                                            |
| `QAPAQ_CRED_GITHUB_TOKEN`            | activa      | 5     | 2   | 1   | 0   | 2   | —           | github-utf16-gap                             |
| `QAPAQ_CRED_SLACK_TOKEN`             | activa      | 3     | 1   | 0   | 0   | 2   | —           | —                                            |
| `QAPAQ_CRED_GOOGLE_API_KEY`          | activa      | 2     | 1   | 0   | 0   | 1   | —           | —                                            |
| `QAPAQ_CRED_AZURE_STORAGE_KEY`       | activa      | 3     | 1   | 0   | 0   | 2   | —           | —                                            |
| `QAPAQ_CRED_OPENAI_API_KEY`          | activa      | 4     | 2   | 0   | 1   | 1   | —           | openai-task-id-gap                           |
| `QAPAQ_CRED_AWS_ACCESS_KEY_PAIR`     | apagada     | 3     | 1   | 0   | 0   | 2   | —           | —                                            |
| `QAPAQ_SECRET_DATABASE_CONNECTION`   | apagada     | 5     | 2   | 0   | 1   | 2   | —           | db-template-gap                              |
| `QAPAQ_SECRET_CREDENTIAL_ASSIGNMENT` | apagada     | 3     | 1   | 0   | 1   | 1   | —           | assignment-distant-gap                       |
| `QAPAQ_PII_PERU_DNI_CONTEXTUAL`      | apagada     | 6     | 3   | 0   | 1   | 2   | —           | dni-distant-label-gap                        |
| `QAPAQ_PII_PERU_RUC_CONTEXTUAL`      | apagada     | 5     | 2   | 0   | 2   | 1   | —           | ruc-inside-word-gap, ruc-bad-check-digit-gap |
| `QAPAQ_DLP_EXACT_FILE_FINGERPRINT`   | activa      | 3     | 2   | 0   | 0   | 1   | —           | —                                            |

| Caso                     | Regla                              | Tipo          | Esperado                           | Observado                          | Resultado       |
| ------------------------ | ---------------------------------- | ------------- | ---------------------------------- | ---------------------------------- | --------------- |
| pem-rsa-pos              | QAPAQ_CRED_PRIVATE_KEY_PEM         | positive      | QAPAQ_CRED_PRIVATE_KEY_PEM         | QAPAQ_CRED_PRIVATE_KEY_PEM         | coincide        |
| pem-openssh-pos          | QAPAQ_CRED_PRIVATE_KEY_PEM         | positive      | QAPAQ_CRED_PRIVATE_KEY_PEM         | QAPAQ_CRED_PRIVATE_KEY_PEM         | coincide        |
| pem-training-allowed     | QAPAQ_CRED_PRIVATE_KEY_PEM         | allowed       | QAPAQ_CRED_PRIVATE_KEY_PEM         | QAPAQ_CRED_PRIVATE_KEY_PEM         | coincide        |
| pem-public-neg           | QAPAQ_CRED_PRIVATE_KEY_PEM         | hard_negative | —                                  | —                                  | coincide        |
| pem-certificate-neg      | QAPAQ_CRED_PRIVATE_KEY_PEM         | hard_negative | —                                  | —                                  | coincide        |
| pem-encrypted-boundary   | QAPAQ_CRED_PRIVATE_KEY_PEM         | boundary      | —                                  | —                                  | coincide        |
| github-classic-pos       | QAPAQ_CRED_GITHUB_TOKEN            | positive      | QAPAQ_CRED_GITHUB_TOKEN            | QAPAQ_CRED_GITHUB_TOKEN            | coincide        |
| github-fine-grained-pos  | QAPAQ_CRED_GITHUB_TOKEN            | positive      | QAPAQ_CRED_GITHUB_TOKEN            | QAPAQ_CRED_GITHUB_TOKEN            | coincide        |
| github-placeholder-neg   | QAPAQ_CRED_GITHUB_TOKEN            | hard_negative | —                                  | —                                  | coincide        |
| github-docs-neg          | QAPAQ_CRED_GITHUB_TOKEN            | hard_negative | —                                  | —                                  | coincide        |
| github-utf16-gap         | QAPAQ_CRED_GITHUB_TOKEN            | positive      | QAPAQ_CRED_GITHUB_TOKEN            | —                                  | brecha conocida |
| slack-bot-pos            | QAPAQ_CRED_SLACK_TOKEN             | positive      | QAPAQ_CRED_SLACK_TOKEN             | QAPAQ_CRED_SLACK_TOKEN             | coincide        |
| slack-short-neg          | QAPAQ_CRED_SLACK_TOKEN             | hard_negative | —                                  | —                                  | coincide        |
| slack-docs-neg           | QAPAQ_CRED_SLACK_TOKEN             | hard_negative | —                                  | —                                  | coincide        |
| google-api-key-pos       | QAPAQ_CRED_GOOGLE_API_KEY          | positive      | QAPAQ_CRED_GOOGLE_API_KEY          | QAPAQ_CRED_GOOGLE_API_KEY          | coincide        |
| google-truncated-neg     | QAPAQ_CRED_GOOGLE_API_KEY          | hard_negative | —                                  | —                                  | coincide        |
| azure-storage-pos        | QAPAQ_CRED_AZURE_STORAGE_KEY       | positive      | QAPAQ_CRED_AZURE_STORAGE_KEY       | QAPAQ_CRED_AZURE_STORAGE_KEY       | coincide        |
| azure-placeholder-neg    | QAPAQ_CRED_AZURE_STORAGE_KEY       | hard_negative | —                                  | —                                  | coincide        |
| azure-sas-neg            | QAPAQ_CRED_AZURE_STORAGE_KEY       | hard_negative | —                                  | —                                  | coincide        |
| openai-project-pos       | QAPAQ_CRED_OPENAI_API_KEY          | positive      | QAPAQ_CRED_OPENAI_API_KEY          | QAPAQ_CRED_OPENAI_API_KEY          | coincide        |
| openai-legacy-pos        | QAPAQ_CRED_OPENAI_API_KEY          | positive      | QAPAQ_CRED_OPENAI_API_KEY          | QAPAQ_CRED_OPENAI_API_KEY          | coincide        |
| openai-short-neg         | QAPAQ_CRED_OPENAI_API_KEY          | hard_negative | —                                  | —                                  | coincide        |
| openai-task-id-gap       | QAPAQ_CRED_OPENAI_API_KEY          | hard_negative | —                                  | QAPAQ_CRED_OPENAI_API_KEY          | brecha conocida |
| aws-pair-pos             | QAPAQ_CRED_AWS_ACCESS_KEY_PAIR     | positive      | QAPAQ_CRED_AWS_ACCESS_KEY_PAIR     | QAPAQ_CRED_AWS_ACCESS_KEY_PAIR     | coincide        |
| aws-id-only-neg          | QAPAQ_CRED_AWS_ACCESS_KEY_PAIR     | hard_negative | —                                  | —                                  | coincide        |
| aws-secret-only-neg      | QAPAQ_CRED_AWS_ACCESS_KEY_PAIR     | hard_negative | —                                  | —                                  | coincide        |
| db-postgres-pos          | QAPAQ_SECRET_DATABASE_CONNECTION   | positive      | QAPAQ_SECRET_DATABASE_CONNECTION   | QAPAQ_SECRET_DATABASE_CONNECTION   | coincide        |
| db-mongodb-pos           | QAPAQ_SECRET_DATABASE_CONNECTION   | positive      | QAPAQ_SECRET_DATABASE_CONNECTION   | QAPAQ_SECRET_DATABASE_CONNECTION   | coincide        |
| db-no-password-neg       | QAPAQ_SECRET_DATABASE_CONNECTION   | hard_negative | —                                  | —                                  | coincide        |
| db-short-password-neg    | QAPAQ_SECRET_DATABASE_CONNECTION   | hard_negative | —                                  | —                                  | coincide        |
| db-template-gap          | QAPAQ_SECRET_DATABASE_CONNECTION   | hard_negative | —                                  | QAPAQ_SECRET_DATABASE_CONNECTION   | brecha conocida |
| assignment-pos           | QAPAQ_SECRET_CREDENTIAL_ASSIGNMENT | positive      | QAPAQ_SECRET_CREDENTIAL_ASSIGNMENT | QAPAQ_SECRET_CREDENTIAL_ASSIGNMENT | coincide        |
| assignment-masked-neg    | QAPAQ_SECRET_CREDENTIAL_ASSIGNMENT | hard_negative | —                                  | —                                  | coincide        |
| assignment-distant-gap   | QAPAQ_SECRET_CREDENTIAL_ASSIGNMENT | hard_negative | —                                  | QAPAQ_SECRET_CREDENTIAL_ASSIGNMENT | brecha conocida |
| dni-form-pos             | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | positive      | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | coincide        |
| dni-long-label-pos       | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | positive      | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | coincide        |
| dni-allowed-template     | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | allowed       | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | coincide        |
| dni-isolated-neg         | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | hard_negative | —                                  | —                                  | coincide        |
| dni-nine-digits-neg      | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | hard_negative | —                                  | —                                  | coincide        |
| dni-distant-label-gap    | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | hard_negative | —                                  | QAPAQ_PII_PERU_DNI_CONTEXTUAL      | brecha conocida |
| ruc-natural-pos          | QAPAQ_PII_PERU_RUC_CONTEXTUAL      | positive      | QAPAQ_PII_PERU_RUC_CONTEXTUAL      | QAPAQ_PII_PERU_RUC_CONTEXTUAL      | coincide        |
| ruc-company-pos          | QAPAQ_PII_PERU_RUC_CONTEXTUAL      | positive      | QAPAQ_PII_PERU_RUC_CONTEXTUAL      | QAPAQ_PII_PERU_RUC_CONTEXTUAL      | coincide        |
| ruc-isolated-neg         | QAPAQ_PII_PERU_RUC_CONTEXTUAL      | hard_negative | —                                  | —                                  | coincide        |
| ruc-inside-word-gap      | QAPAQ_PII_PERU_RUC_CONTEXTUAL      | hard_negative | —                                  | QAPAQ_PII_PERU_RUC_CONTEXTUAL      | brecha conocida |
| ruc-bad-check-digit-gap  | QAPAQ_PII_PERU_RUC_CONTEXTUAL      | hard_negative | —                                  | QAPAQ_PII_PERU_RUC_CONTEXTUAL      | brecha conocida |
| fingerprint-original     | QAPAQ_DLP_EXACT_FILE_FINGERPRINT   | positive      | QAPAQ_DLP_EXACT_FILE_FINGERPRINT   | QAPAQ_DLP_EXACT_FILE_FINGERPRINT   | coincide        |
| fingerprint-copy         | QAPAQ_DLP_EXACT_FILE_FINGERPRINT   | positive      | QAPAQ_DLP_EXACT_FILE_FINGERPRINT   | QAPAQ_DLP_EXACT_FILE_FINGERPRINT   | coincide        |
| fingerprint-one-byte-neg | QAPAQ_DLP_EXACT_FILE_FINGERPRINT   | hard_negative | —                                  | —                                  | coincide        |
| benign-notes             | none                               | hard_negative | —                                  | —                                  | coincide        |
| benign-amounts-csv       | none                               | hard_negative | —                                  | —                                  | coincide        |
