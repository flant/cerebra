<h1 align="center">
  <img src="web/frontend/public/favicon.svg" width="48" height="48" alt=""><br>
  Cerebra
</h1>

<p align="center">
  单二进制文件部署的 Elasticsearch 与 OpenSearch 集群运维 Web 控制台。
</p>

<p align="center">
  <a href="https://github.com/flant/cerebra/releases/latest"><img src="https://img.shields.io/github/v/release/flant/cerebra?label=release" alt="最新版本"></a>
  <a href="https://github.com/flant/cerebra/pkgs/container/cerebra"><img src="https://img.shields.io/badge/container-ghcr.io-2496ED?logo=docker&logoColor=white" alt="容器镜像"></a>
  <a href="https://artifacthub.io/packages/helm/cerebra/cerebra"><img src="https://img.shields.io/endpoint?url=https://artifacthub.io/badge/repository/cerebra" alt="Artifact Hub"></a>
  <img src="https://img.shields.io/badge/OpenSearch-2%20%7C%203-005EB8" alt="OpenSearch 2 与 3">
  <img src="https://img.shields.io/badge/Elasticsearch-8%20%7C%209-005571" alt="Elasticsearch 8 与 9">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/flant/cerebra" alt="Apache-2.0 许可证"></a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.ru.md">Русский</a> ·
  <strong>中文</strong>
</p>

一个静态 Go 二进制文件即可集中运维多个 Elasticsearch 与 OpenSearch 集群：直观查看分片分布与节点负载、保存前校验合并后的索引模板、按需恢复单个快照索引，并支持按集群配置的 OIDC 与 RBAC 权限控制。

![从分片分布视图切换到六节点负载页面，再返回矩阵视图检查主分片](docs/assets/shards.gif)

## 为什么做 Cerebra

日常运维 Elasticsearch 8/9 与 OpenSearch 2/3 集群时，团队经常反复遇到三个痛点：

- **Kibana 与 OpenSearch Dashboards 面向日志分析，而非集群日常运维**：排查未分配分片的原因、定位 JVM 堆内存或磁盘告急的节点、核对哪些索引缺少快照，依然不得不在 Dev Tools 中手敲 `_cat/shards`、`_cluster/allocation/explain` 和 `_snapshot` 命令。
- **多集群环境下共享管理员账号风险过高**：运维团队需要统一入口接入多个集群，通过 Dex、Keycloak 或 GitLab SSO 登录，并按集群划分角色（如生产只读、测试可改模板），同时对写操作记录审计日志并用租约防止多副本并发冲突。
- **运维控制台不该自带 JVM 和外部数据库**：Cerebra 编译为内嵌 React 界面的单个静态 Go 二进制文件，内存占用极低，无需额外数据库，一套界面同时管理 OpenSearch 2/3 与 Elasticsearch 8/9。

## 快速开始

一分钟内将 Cerebra 连接到现有的 Elasticsearch 或 OpenSearch 集群。

### 1. 使用 Docker 运行

创建最小化配置文件 `config.yaml`：

```yaml
hosts:
  - name: my-cluster
    url: https://search.example.com:9200
    # skipTlsVerify: true  # 仅限开发环境的自签名证书
    roleMapping:
      basicUsers:
        admin: admin
auth:
  session:
    cookieSecure: false # 仅限本地 HTTP；生产环境 HTTPS 下请保持 true
```

为 `admin` 账号交互式生成 bcrypt 密码哈希（无需安装额外工具）：

```sh
docker run --rm -it ghcr.io/flant/cerebra:latest hash-password
```

导出会话签名密钥和上一步输出的哈希（请保留单引号，避免 Shell 展开哈希中的 `$` 符号），然后启动容器：

```sh
export CEREBRA_AUTH_SESSION_SECRET=$(openssl rand -base64 32)
export CEREBRA_AUTH_BASIC_USERS='[{"username":"admin","passwordHash":"<bcrypt-hash>"}]'

docker run --rm -p 127.0.0.1:5173:5173 \
  -v "$PWD/config.yaml:/etc/cerebra/config.yaml:ro" \
  -e CEREBRA_AUTH_SESSION_SECRET \
  -e CEREBRA_AUTH_BASIC_USERS \
  -e CEREBRA_HOST_0_AUTH_USER=elastic \
  -e CEREBRA_HOST_0_AUTH_PASS='your-cluster-password' \
  ghcr.io/flant/cerebra:latest
```

如果目标集群不需要 HTTP 基本认证，可省略 `CEREBRA_HOST_0_AUTH_USER` 和 `CEREBRA_HOST_0_AUTH_PASS`。使用[双向 TLS](docs/configuration.md#mutual-tls) 时，请以只读方式挂载客户端证书和私钥，并在对应集群的 `clientCertFile` 和 `clientKeyFile` 中填写路径。启动后访问 [http://127.0.0.1:5173](http://127.0.0.1:5173) 并使用 `admin` 登录。

### 2. 使用 Helm 部署到 Kubernetes

参考 [Helm Chart 最小配置示例](.helm/README.md#install) 准备私有 `values.yaml`，然后从 OCI 仓库安装：

```sh
helm upgrade --install cerebra oci://ghcr.io/flant/charts/cerebra \
  --namespace cerebra --create-namespace \
  -f values.yaml --wait
```

### 3. 运行预编译二进制文件（Linux / macOS）

从 [GitHub Releases](https://github.com/flant/cerebra/releases/latest) 下载对应 `linux` 或 `darwin`（`amd64` / `arm64`）的压缩包，解压后使用上述 `config.yaml` 和环境变量启动：

```sh
tar -xzf cerebra-*-linux-amd64.tar.gz
./cerebra hash-password
./cerebra -config config.yaml
```

> [!TIP]
> **手边没有集群？** 克隆仓库并运行 `python3 docs/examples/start.py --seed`，即可启动包含示例索引、模板和快照的一次性本地 OpenSearch 演示环境。详情见 [本地演示指南](docs/quickstart.md)。

## 核心功能

- **分片分布与排障**：支持表格与矩阵两种视图，查看未分配分片原因、迁移分片或排空节点以便维护（[文档](docs/console.md#locate-a-shard)）。
- **节点负载监控**：对比各节点的磁盘占用、JVM 堆内存、CPU 与 1 分钟负载，支持自定义告警阈值（[文档](docs/console.md#investigate-a-busy-node)）。
- **索引模板可视化编辑与保存前校验**：支持表单与 JSON 编辑索引模板和组件模板，保存前直接查看合并生效的设置与映射（[文档](docs/console.md#preview-an-index-template)）。
- **快照与按需恢复**：查看跨仓库备份覆盖率、带前缀恢复指定索引，并实时追踪恢复进度（[文档](docs/snapshots.md)）。
- **多集群精细化 RBAC**：支持本地账号、Dex、Keycloak 和 GitLab OIDC 登录，可按集群分配内置或自定义角色（[文档](docs/permissions.md)）。
- **生产级运维能力**：多副本写操作租约协调、结构化审计日志、Prometheus `/metrics` 指标及开箱即用的 Grafana 仪表盘（[文档](docs/deployment.md#monitoring)）。

<details>
<summary>保存前查看合并生效的索引模板</summary>

![打开 logs 模板、检查映射并预览保存前生效配置](docs/assets/templates.gif)

</details>

<details>
<summary>使用新名称恢复单个索引</summary>

![从快照中选择单个索引、配置前缀并检查副本与别名选项](docs/assets/restore.gif)

</details>

## 兼容性

| 支持的搜索引擎 | [集成测试套件](scripts/test-compatibility.py) 已验证版本 |
| --- | --- |
| OpenSearch 2 与 3 | 2.0.0, 2.16.0, 2.19.4, 3.0.0, 3.10.1 |
| Elasticsearch 8 与 9 | 8.0.0, 8.19.0, 9.0.0, 9.1.0 |

如需在本地一次性集群上运行兼容性测试，请参考 [兼容性测试说明](docs/development.md#compatibility-tests)。

## 详细文档

`docs/` 目录下的完整文档目前为英文编写。

| 文档 | 内容说明 |
| --- | --- |
| [控制台使用指南](docs/console.md) | 分片视图、节点诊断、索引操作与模板预览 |
| [快照与恢复](docs/snapshots.md) | 备份覆盖率、按前缀选择性恢复与进度追踪 |
| [配置参考](docs/configuration.md) | 完整 YAML 字段、阈值参数与环境变量覆盖 |
| [认证与权限控制](docs/permissions.md) | 本地用户、Dex、Keycloak、GitLab OIDC、自定义角色与后端账号权限 |
| [部署与监控](docs/deployment.md) | 容器部署、Helm、多副本扩缩容、Prometheus 指标与 Grafana 仪表盘 |
| [Helm Chart](.helm/README.md) | `values.yaml` 参数、Ingress、TLS、DexClient、VPA 与 PodMonitor |
| [系统架构](docs/architecture.md) | 请求链路、快照缓存、多副本写租约与审计日志 |
| [本地演示](docs/quickstart.md) | 使用 Docker Compose 启动带示例数据的本地 OpenSearch |
| [开发指南](docs/development.md) | 从源码构建、测试套件与兼容性矩阵 |
| [贡献指南](CONTRIBUTING.md) | PR 标题规范、发布范围标签与 Chart 开发规范 |

## 安全与许可证

如发现安全漏洞，请按照 [SECURITY.md](SECURITY.md) 通过私密通道报告。

Cerebra 基于 [Apache License 2.0](LICENSE) 开源。
Go、npm 第三方依赖及内置字体（Inter、IBM Plex Mono）的许可声明见 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)。
