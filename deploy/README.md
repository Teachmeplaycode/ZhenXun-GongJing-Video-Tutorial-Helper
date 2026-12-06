# 部署流程总览

帧寻支持三种部署/运行方式，可按场景选择：

## 1. 本机桌面使用 / 调试
- **开发模式（热重载）**：`./dev.sh` 或 `python3 start.py`（自动安装 `--extra study` 学习工作台依赖）
- **本机单进程生产模式**：`python3 start.py --prod`（构建前端后由 `uvicorn cloud_app:app` 单端口托管 `http://127.0.0.1:8000`）
- **环境与模型一键配置**：启动后打开左下角 **设置 → 环境与模型**，可图形化检测并一键安装学习组件、Chromium、Alcedo、本地语音/OCR，以及安装/启动 Ollama 与下载模型。

## 2. 任意服务器 / 私有容器一键部署
```bash
# 可先在 backend/.env 填入 API Key 等密钥（不会打进镜像）
./deploy/deploy.sh local-docker
# 默认运行在 http://127.0.0.1:8000（可通过 ZHENXUN_PORT=9000 修改端口）
```
使用 [docker-compose.local.yaml](docker-compose.local.yaml)，数据持久化到 `backend/data`。

## 3. 线上生产环境（`linyi.work/ZhenXun`）发布流程
1. 在 `codex/linyi-dev` 完成验收后，先运行本地上线前校验：
   ```bash
   ./deploy/deploy.sh check
   # 若本机装有 Docker，可再跑完整容器冒烟测试：
   ./deploy/deploy.sh docker-smoke
   ```
2. 确认无误后将变更合入 `main` 并推送，GitHub Actions（[ci.yml](../.github/workflows/ci.yml)）会自动完成测试、镜像构建与零停机热切换部署（见 [linyi/README.md](linyi/README.md)）。
