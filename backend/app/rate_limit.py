"""全局限流器。

放在独立模块而不是 main.py，是因为路由模块要在导入期拿到同一个 Limiter 实例
去挂 @limiter.limit 装饰器；从 main 导入会形成循环依赖。
"""
import os
import re

from fastapi import Request
from slowapi import Limiter
from slowapi.util import get_remote_address

RATE_LIMIT_ENABLED = os.getenv("RATE_LIMIT_ENABLED", "true").lower() == "true"

# 匿名提交的默认额度。按设备码计，一个人一次作答绰绰有余；
# 会场场景可通过 SURVEY_SUBMIT_LIMIT 临时调高。
SURVEY_SUBMIT_LIMIT = os.getenv("SURVEY_SUBMIT_LIMIT", "60/minute")

# 打开匿名问卷（含口令校验）的额度。设口令的问卷靠这个挡暴力猜口令；
# 正常填答人刷新几次远到不了上限，所以对没设口令的问卷也只是顺手加的保险。
SURVEY_OPEN_LIMIT = os.getenv("SURVEY_OPEN_LIMIT", "30/minute")

_DEVICE_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


def survey_submit_key(request: Request) -> str:
    """匿名提交的限流键。

    API 在 nginx 后面，直接用 remote address 会把所有访客算成同一个网关 IP，
    几百人扫码时共用一个 60/min 的桶。优先按设备码分桶；没有设备码时退回
    IP + share_token，避免不同问卷互相挤占。
    """
    device = (request.headers.get("x-device-id") or "").strip()
    if _DEVICE_RE.fullmatch(device):
        return f"device:{device}"
    share_token = request.path_params.get("share_token", "")
    return f"ip:{get_remote_address(request)}:{share_token}"


limiter = Limiter(key_func=get_remote_address, enabled=RATE_LIMIT_ENABLED)
