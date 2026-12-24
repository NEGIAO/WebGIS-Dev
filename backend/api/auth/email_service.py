"""
邮件发送服务 — 基于 SMTP 协议发送验证码邮件（阿里云邮件推送）。

使用 Python 内置 smtplib + email 模块，无需额外依赖。
邮件认证与内容只在完成 TLS 握手后发送。465 使用隐式 TLS；其他支持的端口使用 STARTTLS。
"""

import logging
import smtplib
import ssl
import time
import asyncio
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr
from html import escape as html_escape

from config import get_settings

logger = logging.getLogger(__name__)

# SMTP 配置（阿里云邮件推送；80 可用 STARTTLS，465 使用隐式 TLS）
# 主机/端口为 L1（根 .env），账号/密码为 L3（HF Secrets），统一经 config 读取。


def _smtp_config() -> tuple[str, int, str, str, str]:
    """返回 (host, port, user, reply, password)；读取 get_settings() 快照（进程内 lru_cache，配置变更需重启生效）。"""
    s = get_settings()
    return s.smtp_host, s.smtp_port, s.smtp_user, s.smtp_reply, s.smtp_password

# 验证码用途中文映射
_PURPOSE_LABELS = {
    "register": "注册账号",
    "reset_password": "重置密码",
    "bind_email": "绑定邮箱",
}


def _build_verification_html(code: str, purpose: str, expire_minutes: int = 5) -> str:
    """构建验证码邮件的 HTML 内容。"""
    purpose_label = _PURPOSE_LABELS.get(purpose, "验证身份")

    return f"""
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin: 0; padding: 0; background-color: #f4f7f5; font-family: 'Segoe UI', Arial, sans-serif;">
        <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f4f7f5; padding: 40px 0;">
            <tr>
                <td align="center">
                    <table width="480" cellpadding="0" cellspacing="0" style="background: #ffffff; border-radius: 12px; box-shadow: 0 4px 20px rgba(0,0,0,0.08); overflow: hidden;">
                        <tr>
                            <td style="background: linear-gradient(135deg, #2f9a57, #1a7a3a); padding: 28px 32px; text-align: center;">
                                <h1 style="color: #ffffff; margin: 0; font-size: 22px; font-weight: 700; letter-spacing: 0.5px;">
                                    🌍 NEGIAO's WebGIS
                                </h1>
                                <p style="color: rgba(255,255,255,0.85); margin: 8px 0 0; font-size: 14px;">
                                    邮箱验证码 — {purpose_label}
                                </p>
                            </td>
                        </tr>
                        <tr>
                            <td style="padding: 32px;">
                                <p style="color: #333; font-size: 15px; line-height: 1.6; margin: 0 0 20px;">
                                    您好，您正在进行<strong>{purpose_label}</strong>操作，验证码如下：
                                </p>
                                <div style="background: #f0faf4; border: 2px dashed #2f9a57; border-radius: 10px; padding: 20px; text-align: center; margin: 0 0 24px;">
                                    <span style="font-size: 36px; font-weight: 800; color: #2f9a57; letter-spacing: 8px; font-family: 'Courier New', monospace;">
                                        {code}
                                    </span>
                                </div>
                                <p style="color: #666; font-size: 13px; line-height: 1.6; margin: 0 0 8px;">
                                    ⏰ 验证码有效期为 <strong>{expire_minutes} 分钟</strong>，请尽快使用。
                                </p>
                                <p style="color: #999; font-size: 12px; line-height: 1.5; margin: 0;">
                                    如果您没有进行此操作，请忽略此邮件，您的账号安全不受影响。
                                </p>
                            </td>
                        </tr>
                        <tr>
                            <td style="background: #f8f9fa; padding: 16px 32px; text-align: center; border-top: 1px solid #eee;">
                                <p style="color: #aaa; font-size: 11px; margin: 0;">
                                    此邮件由系统自动发送，请勿直接回复 · NEGIAO's WebGIS
                                </p>
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        </table>
    </body>
    </html>
    """


def _send_email_sync(to_email: str, subject: str, html_body: str) -> bool:
    """
    通过阿里云邮件推送 SMTP 发送邮件。
    465 使用隐式 TLS；25/80/587 必须成功 STARTTLS 才认证和发送。未知端口 fail closed。
    自动重试：失败后最多重试 2 次（共 3 次），间隔 1s → 2s 指数退避。
    """
    smtp_host, smtp_port, smtp_user, smtp_reply, smtp_password = _smtp_config()
    if not smtp_user or not smtp_password:
        logger.error("SMTP 配置不完整：SMTP_USER 或 SMTP_PASSWORD 未设置（L3 HF Secrets）")
        return False

    # 构建邮件
    msg = MIMEMultipart("alternative")
    msg["From"] = formataddr(("WebGIS", smtp_user))
    msg["To"] = to_email
    msg["Subject"] = subject
    # 回信地址：SMTP_REPLY 配置后写入 Reply-To 头（阿里云 SMTP 不会自动带出，需显式设置）
    if smtp_reply:
        msg["Reply-To"] = smtp_reply
    msg.attach(MIMEText(html_body, "html", "utf-8"))

    # 重试参数
    max_attempts = 3
    last_error = None

    for attempt in range(1, max_attempts + 1):
        server = None
        try:
            logger.info(
                "SMTP 发送尝试 %d/%d: %s:%s -> %s",
                attempt, max_attempts, smtp_host, smtp_port, to_email,
            )
            if smtp_port == 465:
                server = smtplib.SMTP_SSL(
                    smtp_host,
                    smtp_port,
                    timeout=10,
                    context=ssl.create_default_context(),
                )
            elif smtp_port in {25, 80, 587}:
                server = smtplib.SMTP(smtp_host, smtp_port, timeout=10)
                server.ehlo()
                # 不允许在 STARTTLS 不可用或握手失败时退回明文认证。
                server.starttls(context=ssl.create_default_context())
                server.ehlo()
            else:
                raise ValueError(f"不支持的 SMTP_TLS 端口: {smtp_port}")
            server.login(smtp_user, smtp_password)
            server.sendmail(smtp_user, [to_email], msg.as_string())
            logger.info("验证码邮件已发送至 %s", to_email)
            return True
        except Exception as e:
            last_error = e
            logger.warning(
                "邮件发送失败（尝试 %d/%d）: %s (类型: %s)",
                attempt, max_attempts, str(e), type(e).__name__,
            )
            if attempt < max_attempts:
                delay = 2 ** (attempt - 1)  # 1s, 2s
                logger.info("将在 %d 秒后重试...", delay)
                time.sleep(delay)
        finally:
            if server is not None:
                try:
                    server.quit()
                except Exception:
                    pass

    logger.error(
        "邮件发送最终失败（%d 次均失败）: %s (类型: %s)",
        max_attempts, str(last_error), type(last_error).__name__,
    )
    return False


async def send_verification_email(
    to_email: str,
    code: str,
    purpose: str,
    expire_minutes: int = 5,
) -> bool:
    """异步发送验证码邮件。"""
    purpose_label = _PURPOSE_LABELS.get(purpose, "验证身份")
    subject = f"【WebGIS】{purpose_label}验证码：{code}"
    html_body = _build_verification_html(code, purpose, expire_minutes)

    logger.info("准备发送验证码邮件: %s (用途: %s)", to_email, purpose)
    result = await asyncio.to_thread(_send_email_sync, to_email, subject, html_body)
    logger.info("验证码邮件发送结果: %s -> %s", to_email, "成功" if result else "失败")
    return result


def _build_alert_html(title: str, lines: list[str]) -> str:
    """构建运维告警邮件 HTML。title 一律转义；lines 为内部已转义的 HTML 片段。"""
    safe_title = html_escape(title, quote=True)
    items = "\n".join(
        f'<li style="margin:0 0 8px;color:#333;font-size:14px;line-height:1.6;">{line}</li>'
        for line in lines
    )
    return f"""
    <!DOCTYPE html>
    <html>
    <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
    <body style="margin:0;padding:0;background-color:#f4f7f5;font-family:'Segoe UI',Arial,sans-serif;">
      <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f7f5;padding:32px 0;">
        <tr><td align="center">
          <table width="520" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,0.08);overflow:hidden;">
            <tr>
              <td style="background:linear-gradient(135deg,#c0392b,#922b21);padding:24px 32px;text-align:center;">
                <h1 style="color:#fff;margin:0;font-size:20px;font-weight:700;">NEGIAO's WebGIS</h1>
                <p style="color:rgba(255,255,255,0.9);margin:8px 0 0;font-size:14px;">{safe_title}</p>
              </td>
            </tr>
            <tr>
              <td style="padding:28px 32px;">
                <ul style="margin:0;padding-left:20px;">{items}</ul>
                <p style="color:#999;font-size:12px;margin:20px 0 0;">此邮件由系统自动发送，请勿直接回复 · WebGIS 运维告警</p>
              </td>
            </tr>
          </table>
        </td></tr>
      </table>
    </body>
    </html>
    """


async def send_alert_email(to_email: str, subject: str, lines: list[str]) -> bool:
    """异步发送运维告警邮件（Space 构建/运行失败等）。"""
    if not to_email:
        logger.warning("告警邮件跳过：未配置收件人")
        return False
    html_body = _build_alert_html(subject, lines)
    logger.info("准备发送告警邮件: %s (%s)", to_email, subject)
    result = await asyncio.to_thread(_send_email_sync, to_email, subject, html_body)
    logger.info("告警邮件发送结果: %s -> %s", to_email, "成功" if result else "失败")
    return result


def check_smtp_configured() -> bool:
    """检查邮件服务配置是否完整（USER、PASSWORD、HOST、PORT 四要素）。"""
    smtp_host, smtp_port, smtp_user, smtp_reply, smtp_password = _smtp_config()
    if not smtp_user or not smtp_password:
        return False
    if not smtp_host:
        return False
    if not isinstance(smtp_port, int) or smtp_port not in {25, 80, 465, 587}:
        return False
    return True
