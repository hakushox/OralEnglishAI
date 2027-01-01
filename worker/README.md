# SpeakNatural 翻译私测

这里是独立的 FastAPI 服务，桌面端和扩展尚未接入。只接受固定的英译中请求。客户端提交 `POST /translate`，使用 `Authorization: Bearer <私测令牌>`，正文形如 `{"texts":["Hello"]}`。单次最多 16 条、4500 个字符，响应按顺序返回 `translations` 和 `source`。

## 本机模拟

在项目根目录运行，模拟不读取个人凭据、不发起模型请求。

```sh
export PILOT_MOCK=1
export PILOT_TOKEN="$(venv/bin/python -c 'import secrets;print(secrets.token_hex(32))')"
venv/bin/python -B -m uvicorn worker.src.main:app --port 8766 --host 127.0.0.1 --no-access-log
```

测速进程需使用同一个 PILOT_TOKEN。在项目根目录用 `venv/bin/python -B -m worker.bench` 验证 9 个模拟请求。用 `venv/bin/python -B -m unittest worker.test_pilot` 跑隔离测试。

## Workers 私测

在 worker 目录使用 uv、Node 和 npm。运行 `uv sync`，然后用 `uv run pywrangler dev --local --port 8766` 验证运行时。`uv run pywrangler deploy --dry-run` 仅检查打包。固定 FastAPI 版本以避免启动阶段加载会生成随机数的遥测依赖。

获准部署后，通过 Wrangler 登录并部署，使用 Workers Secrets 配置独立的 PILOT_TOKEN（随机生成至少 32 字节）及 GROQ_API_KEY。两者都不放进 Git、扩展或桌面安装包。当前未配置会返回 503。不要公开分享测试令牌。默认使用 llama-3.1-8b-instant，模型可在 wrangler.toml 修改。限流按边缘位置生效，每 60 秒 12 次，不提供全局预算上限。公开上线前需另做用户认证和预算控制。

## 真实测速

仅由管理员在本机安全注入 PILOT_TOKEN 和 GROQ_API_KEY，确保 GROQ_MODEL 与部署配置相同。从项目根目录运行 `venv/bin/python -B -m worker.bench --host speaknatural-pilot.你的子域.workers.dev`。使用固定示例，9 次直连、9 次经 Worker，都会消耗额度。对比完整 JSON 响应时间，不测流式首字。服务不记录请求正文。真实请求内容会经过 Cloudflare 和 Groq。
