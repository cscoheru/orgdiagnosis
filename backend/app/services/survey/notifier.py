"""邮件发送（stdlib smtplib，不引入新依赖）。

配置只从环境变量读取，不落库、不写进问卷对象：
    SMTP_HOST  SMTP_PORT(默认 465)  SMTP_USER  SMTP_PASSWORD
    SMTP_FROM(默认同 SMTP_USER)    SMTP_SSL(默认 true)  SMTP_STARTTLS

发送结果按人记录到 participant.send_log，单个人失败不影响其他人。
"""
from __future__ import annotations

import os
import smtplib
import ssl
from email.header import Header
from email.mime.text import MIMEText
from email.utils import formataddr, formatdate, make_msgid

DEFAULT_SUBJECT = "【{survey_title}】邀请您填写调研问卷"
DEFAULT_BODY = """{name}，您好：

我们正在进行「{survey_title}」的调研，您的判断对本项目非常关键。
问卷为匿名统计口径，个人回答不会单独呈现。

请点击链接作答（预计 10 分钟）：
{link}

截止时间：{deadline}

如链接无法打开，请复制到浏览器地址栏。
"""

PLACEHOLDERS = ("name", "department", "survey_title", "link", "deadline")


def smtp_config() -> dict:
    return {
        "host": os.getenv("SMTP_HOST", "").strip(),
        "port": int(os.getenv("SMTP_PORT", "465") or 465),
        "user": os.getenv("SMTP_USER", "").strip(),
        "password": os.getenv("SMTP_PASSWORD", ""),
        "sender": os.getenv("SMTP_FROM", "").strip() or os.getenv("SMTP_USER", "").strip(),
        "use_ssl": os.getenv("SMTP_SSL", "true").lower() == "true",
        "starttls": os.getenv("SMTP_STARTTLS", "false").lower() == "true",
    }


def is_configured() -> bool:
    cfg = smtp_config()
    return bool(cfg["host"] and cfg["sender"])


def render(template: str, context: dict) -> str:
    """用 {{name}} 风格的占位符渲染，避免 str.format 撞上正文里的花括号。"""
    text = template or ""
    for key in PLACEHOLDERS:
        text = text.replace("{{" + key + "}}", str(context.get(key, "") or ""))
        text = text.replace("{" + key + "}", str(context.get(key, "") or ""))
    return text


def _one_line(value: str) -> str:
    """Header 注入护栏：主题与发件人显示名来自问卷 send_config，收件人来自
    名单导入，都是可被编辑的文本。混入 CR/LF 就能追加 Bcc 之类的额外头，
    所以进 Header 之前先压成一行。"""
    return str(value or "").replace("\r", " ").replace("\n", " ").strip()


def send_email(to_addr: str, subject: str, body: str,
               sender_name: str = "") -> None:
    """单封发送。失败抛异常，由调用方按人记录。"""
    cfg = smtp_config()
    if not cfg["host"]:
        raise RuntimeError("未配置 SMTP_HOST，无法发送邮件")

    to_addr = _one_line(to_addr)
    subject = _one_line(subject)
    sender_name = _one_line(sender_name)
    if not to_addr:
        raise ValueError("收件人为空")

    msg = MIMEText(body, "plain", "utf-8")
    msg["Subject"] = Header(subject, "utf-8")
    msg["From"] = formataddr((str(Header(sender_name, "utf-8")), cfg["sender"])) if sender_name else cfg["sender"]
    msg["To"] = to_addr
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid()

    if cfg["use_ssl"]:
        context = ssl.create_default_context()
        with smtplib.SMTP_SSL(cfg["host"], cfg["port"], timeout=20, context=context) as server:
            if cfg["user"]:
                server.login(cfg["user"], cfg["password"])
            server.sendmail(cfg["sender"], [to_addr], msg.as_string())
    else:
        with smtplib.SMTP(cfg["host"], cfg["port"], timeout=20) as server:
            if cfg["starttls"]:
                server.starttls(context=ssl.create_default_context())
            if cfg["user"]:
                server.login(cfg["user"], cfg["password"])
            server.sendmail(cfg["sender"], [to_addr], msg.as_string())
