<h1 align="center">
  <img src="web/frontend/public/favicon.svg" width="48" height="48" alt=""><br>
  Cerebra
</h1>

<p align="center">
  Операционная веб-консоль для кластеров Elasticsearch и OpenSearch в одном бинарном файле.
</p>

<p align="center">
  <a href="https://github.com/flant/cerebra/releases/latest"><img src="https://img.shields.io/github/v/release/flant/cerebra?label=release" alt="Последний релиз"></a>
  <a href="https://github.com/flant/cerebra/pkgs/container/cerebra"><img src="https://img.shields.io/badge/container-ghcr.io-2496ED?logo=docker&logoColor=white" alt="Образ контейнера"></a>
  <a href="https://artifacthub.io/packages/helm/cerebra/cerebra"><img src="https://img.shields.io/endpoint?url=https://artifacthub.io/badge/repository/cerebra" alt="Artifact Hub"></a>
  <img src="https://img.shields.io/badge/OpenSearch-2%20%7C%203-005EB8" alt="OpenSearch 2 и 3">
  <img src="https://img.shields.io/badge/Elasticsearch-8%20%7C%209-005571" alt="Elasticsearch 8 и 9">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/flant/cerebra" alt="Лицензия Apache-2.0"></a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <strong>Русский</strong> ·
  <a href="README.zh-CN.md">中文</a>
</p>

Карта шардов, живая нагрузка узлов, проверка итоговых шаблонов индексов до сохранения и выборочное восстановление из снапшотов. Вся консоль собрана в один статический Go-бинарник с ролевым доступом отдельно на каждый кластер.

![Размещение шардов, нагрузка шести узлов и просмотр первичного шарда в матрице](docs/assets/shards.gif)

## Зачем мы сделали Cerebra

Ежедневная эксплуатация кластеров Elasticsearch 8 и 9 и OpenSearch 2 и 3 упирается в три практические проблемы:

- **Kibana и OpenSearch Dashboards сделаны под аналитику, а не под эксплуатацию кластера.** Чтобы найти нераспределённый шард, увидеть перегруженный по heap узел или проверить, какие индексы остались без бэкапа, дежурному инженеру приходится писать руками запросы `_cat/shards`, `_cluster/allocation/explain` и `_snapshot` в Dev Tools.
- **Общий пароль администратора опасен, когда кластеров несколько.** Команде нужна единая консоль с SSO через Dex, Keycloak или GitLab и раздельными правами на каждый кластер: в проде только чтение, на стейджинге правка шаблонов, а любая запись фиксируется в аудит-логе и защищена от гонок между репликами.
- **Консоль эксплуатации не должна тянуть за собой JVM и отдельную базу.** Cerebra собирается в один статический Go-бинарник с встроенным интерфейсом, занимает десятки мегабайт памяти и работает одинаково с OpenSearch 2 и 3 и Elasticsearch 8 и 9.

## Как запустить

Подключаем Cerebra к работающему кластеру Elasticsearch или OpenSearch за минуту.

### 1. Запуск в Docker

Готовим минимальный `config.yaml` с адресом кластера:

```yaml
hosts:
  - name: my-cluster
    url: https://search.example.com:9200
    # skipTlsVerify: true  # только для самоподписанных сертификатов на тесте
    roleMapping:
      basicUsers:
        admin: admin
auth:
  session:
    cookieSecure: false # только для локального HTTP; за HTTPS оставляем true
```

Генерируем bcrypt-хэш пароля для учётной записи `admin` (команда запросит пароль интерактивно, сторонние утилиты не нужны):

```sh
docker run --rm -it ghcr.io/flant/cerebra:latest hash-password
```

Экспортируем ключ подписи сессий и полученный хэш (оставляем одинарные кавычки, чтобы оболочка не раскрывала знаки `$` внутри хэша), после чего запускаем контейнер:

```sh
export CEREBRA_AUTH_SESSION_SECRET=$(openssl rand -base64 32)
export CEREBRA_AUTH_BASIC_USERS='[{"username":"admin","passwordHash":"<bcrypt-хэш>"}]'

docker run --rm -p 127.0.0.1:5173:5173 \
  -v "$PWD/config.yaml:/etc/cerebra/config.yaml:ro" \
  -e CEREBRA_AUTH_SESSION_SECRET \
  -e CEREBRA_AUTH_BASIC_USERS \
  -e CEREBRA_HOST_0_AUTH_USER=elastic \
  -e CEREBRA_HOST_0_AUTH_PASS='your-cluster-password' \
  ghcr.io/flant/cerebra:latest
```

Если кластер не требует Basic Auth, переменные `CEREBRA_HOST_0_AUTH_USER` и `CEREBRA_HOST_0_AUTH_PASS` не передаём. Для [mTLS](docs/configuration.md#mutual-tls) монтируем клиентский сертификат и ключ только для чтения и указываем пути в `clientCertFile` и `clientKeyFile` у нужного кластера. После старта открываем [http://127.0.0.1:5173](http://127.0.0.1:5173) и входим под `admin`.

### 2. Выкат в Kubernetes через Helm

Готовим приватный `values.yaml` по [примеру из документации чарта](.helm/README.md#install) и ставим OCI-чарт:

```sh
helm upgrade --install cerebra oci://ghcr.io/flant/charts/cerebra \
  --namespace cerebra --create-namespace \
  -f values.yaml --wait
```

### 3. Готовый бинарник (Linux и macOS)

Забираем архив под `linux` или `darwin` (`amd64` / `arm64`) со страницы [GitHub Releases](https://github.com/flant/cerebra/releases/latest), распаковываем и запускаем с тем же `config.yaml` и переменными окружения:

```sh
tar -xzf cerebra-*-linux-amd64.tar.gz
./cerebra hash-password
./cerebra -config config.yaml
```

> [!TIP]
> **Нет кластера под рукой?** Клонируем репозиторий и запускаем `python3 docs/examples/start.py --seed`: скрипт поднимет одноразовый локальный узел OpenSearch с тестовыми индексами, шаблоном и снапшотом. Подробности в [инструкции по локальному демо](docs/quickstart.md).

## Что умеет Cerebra

- **Разбор размещения шардов** - переключение между таблицей и матрицей, причины нераспределённых шардов, перенос шардов и вывод узла из распределения перед обслуживанием ([руководство](docs/console.md#locate-a-shard)).
- **Поиск нагруженных узлов** - сравнение диска, JVM heap, CPU и минутной нагрузки (load average) по всем узлам с настраиваемыми порогами предупреждений ([руководство](docs/console.md#investigate-a-busy-node)).
- **Правка шаблонов индексов без сюрпризов** - редактирование index templates и component templates в форме или JSON с проверкой итоговых настроек и маппингов до сохранения ([руководство](docs/console.md#preview-an-index-template)).
- **Снапшоты и выборочное восстановление** - проверка покрытия бэкапами по репозиториям, восстановление отдельных индексов с префиксом и отслеживание прогресса ([руководство](docs/snapshots.md)).
- **Разделение прав по кластерам** - вход по локальным учёткам, Dex, Keycloak или GitLab, встроенные и пользовательские роли отдельно для каждого кластера ([руководство](docs/permissions.md)).
- **Эксплуатация в проде** - координация записей между репликами через lease, аудит-логи, метрики Prometheus на `/metrics` и готовый дашборд Grafana ([руководство](docs/deployment.md#monitoring)).

<details>
<summary>Проверка итогового шаблона индекса до сохранения</summary>

![Открытие шаблона logs, проверка маппингов и просмотр итоговых настроек до сохранения](docs/assets/templates.gif)

</details>

<details>
<summary>Восстановление одного индекса под новым именем</summary>

![Выбор одного индекса из снапшота, задание префикса и настройка реплик и алиасов](docs/assets/restore.gif)

</details>

## Совместимость

| Поддерживаемые движки | Версии, проверенные [набором интеграционных тестов](scripts/test-compatibility.py) |
| --- | --- |
| OpenSearch 2 и 3 | 2.0.0, 2.16.0, 2.19.4, 3.0.0, 3.10.1 |
| Elasticsearch 8 и 9 | 8.0.0, 8.19.0, 9.0.0, 9.1.0 |

Прогнать проверки локально на временных кластерах можно по [инструкции в docs/development.md](docs/development.md#compatibility-tests).

## Подробная документация

Основные руководства в каталоге `docs/` написаны на английском языке.

| Документ | Содержание |
| --- | --- |
| [Работа в консоли](docs/console.md) | Просмотр шардов, диагностика узлов, операции с индексами, предпросмотр шаблонов |
| [Снапшоты и восстановление](docs/snapshots.md) | Покрытие бэкапами, восстановление с префиксом, отслеживание прогресса |
| [Конфигурация](docs/configuration.md) | Все поля YAML, пороги метрик, переменные окружения |
| [Аутентификация и RBAC](docs/permissions.md) | Локальные пользователи, Dex, Keycloak, GitLab OIDC, роли и права бэкенд-учётки |
| [Выкат и мониторинг](docs/deployment.md) | Контейнер, Helm, масштабирование реплик, метрики Prometheus, дашборд Grafana |
| [Helm-чарт](.helm/README.md) | Параметры `values.yaml`, Ingress, TLS, DexClient, VPA, PodMonitor |
| [Архитектура](docs/architecture.md) | Проксирование запросов, кеш снапшотов, координация записи, аудит |
| [Локальное демо](docs/quickstart.md) | Одноразовый узел OpenSearch в Docker Compose с тестовыми данными |
| [Разработка](docs/development.md) | Сборка из исходников, наборы тестов, матрица совместимости |
| [Участие в разработке](CONTRIBUTING.md) | Заголовки PR, скоупы релизов, правила для чарта |

## Безопасность и лицензия

Об уязвимостях сообщаем приватно по инструкции в [SECURITY.md](SECURITY.md).

Cerebra распространяется под лицензией [Apache License 2.0](LICENSE).
Лицензии зависимостей Go и npm, а также встроенных шрифтов Inter и IBM Plex Mono перечислены в [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).
