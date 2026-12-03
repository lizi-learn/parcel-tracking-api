"""Query the same public web form as a one-off KDNiao lookup."""

from secrets import choice
import json
import sys

try:
    import requests
except ImportError:
    sys.exit(10)


HOME = "https://www.kdniao.com"
QUERY = "https://coporate.kdniao.com/collecting-service/website/waybill/track/query"
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"
)
KEY_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUV"


def lookup(tracking_number, timeout):
    with requests.Session() as session:
        session.headers.update({
            "Origin": HOME,
            "Referer": f"{HOME}/",
            "User-Agent": USER_AGENT,
        })
        visit = session.get(
            f"{HOME}/",
            params={"deliverNumber": tracking_number},
            timeout=timeout,
            allow_redirects=False,
        )
        if not visit.ok or visit.is_redirect:
            return {"status": visit.status_code}

        response = session.post(
            QUERY,
            json={
                "waybillCode": tracking_number,
                "key": "".join(choice(KEY_ALPHABET) for _ in range(11)),
            },
            timeout=timeout,
            allow_redirects=False,
        )
        result = {"status": response.status_code}
        if response.ok and not response.is_redirect:
            result["data"] = response.json()
        return result


if __name__ == "__main__":
    try:
        print(json.dumps(lookup(sys.stdin.read(65).strip(), float(sys.argv[1]))))
    except requests.Timeout:
        sys.exit(11)
    except ValueError:
        sys.exit(13)
    except requests.RequestException:
        sys.exit(12)
