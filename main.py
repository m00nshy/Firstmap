"""Launch FirstMap in desktop or server mode."""

from __future__ import annotations

import argparse
import os


def _port(raw: str) -> int:
    try:
        port = int(raw)
    except ValueError:
        raise argparse.ArgumentTypeError("端口必须是 1 到 65535 之间的整数") from None
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("端口必须是 1 到 65535 之间的整数")
    return port


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="启动 FirstMap 桌面端或服务器")
    parser.add_argument("--server", action="store_true", help="前台运行 HTTP 服务")
    parser.add_argument("--host", help="服务监听地址，默认 127.0.0.1")
    parser.add_argument("--port", type=_port, help="服务监听端口，默认 8788")
    args = parser.parse_args(argv)

    if not args.server:
        if args.host is not None or args.port is not None:
            parser.error("--host 和 --port 需要与 --server 一起使用")
        from kline_app import main as desktop_main

        desktop_main()
        return

    host = args.host if args.host is not None else os.environ.get("FIRSTMAP_HOST", "127.0.0.1")
    host = host.strip()
    if not host:
        parser.error("监听地址不能为空")
    port = args.port
    if port is None:
        try:
            port = _port(os.environ.get("FIRSTMAP_PORT", "8788"))
        except argparse.ArgumentTypeError as exc:
            parser.error(f"FIRSTMAP_PORT 无效，{exc}")

    from kline_app import serve

    serve(host, port)


if __name__ == "__main__":
    main()
