"""全局限流器。

放在独立模块而不是 main.py，是因为路由模块要在导入期拿到同一个 Limiter 实例
去挂 @limiter.limit 装饰器；从 main 导入会形成循环依赖。
"""
import os

from slowapi import Limiter
from slowapi.util import get_remote_address

RATE_LIMIT_ENABLED = os.getenv("RATE_LIMIT_ENABLED", "true").lower() == "true"

limiter = Limiter(key_func=get_remote_address, enabled=RATE_LIMIT_ENABLED)
