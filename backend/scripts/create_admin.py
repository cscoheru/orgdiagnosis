#!/usr/bin/env python3
"""创建或重置管理员账号。

用法（API 容器内）：
    docker exec -it org-diagnosis-api python scripts/create_admin.py --username admin

密码通过交互输入，不写进 shell 历史；也支持 --password（仅用于自动化，
会留在历史里，不建议）。
"""
import argparse
import getpass
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.admin_auth import create_or_update_user, list_usernames  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--username", help="登录用户名")
    parser.add_argument("--password", help="密码；省略则交互输入")
    parser.add_argument("--list", action="store_true", help="仅列出已有用户名")
    args = parser.parse_args()

    if args.list:
        print("\n".join(list_usernames()) or "(还没有管理员账号)")
        return 0

    if not args.username:
        parser.error("--username 必填")

    password = args.password
    if not password:
        password = getpass.getpass("密码（至少 8 位）: ")
        confirm = getpass.getpass("再输入一次: ")
        if password != confirm:
            print("两次输入不一致")
            return 1

    create_or_update_user(args.username, password)
    print(f"已创建/更新管理员：{args.username}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
