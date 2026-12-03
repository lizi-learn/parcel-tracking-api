from unittest import TestCase
from unittest.mock import Mock, call, patch

from src import kdniao_web


class WebsiteLookupTest(TestCase):
    def test_visits_the_waybill_page_then_queries_in_the_same_session(self):
        session = Mock()
        visit = Mock(ok=True, is_redirect=False)
        payload = {"code": 200, "data": {"traces": []}}
        response = Mock(ok=True, is_redirect=False, status_code=200)
        response.json.return_value = payload
        session.get.return_value = visit
        session.post.return_value = response

        with patch.object(kdniao_web.requests, "Session") as session_factory:
            session_factory.return_value.__enter__.return_value = session
            result = kdniao_web.lookup("DEMO123456", 10)

        self.assertEqual(result, {"status": 200, "data": payload})
        self.assertEqual(
            session.get.call_args,
            call(
                f"{kdniao_web.HOME}/",
                params={"deliverNumber": "DEMO123456"},
                timeout=10,
                allow_redirects=False,
            ),
        )
        body = session.post.call_args.kwargs["json"]
        self.assertEqual(body["waybillCode"], "DEMO123456")
        self.assertRegex(body["key"], r"^[0-9A-V]{11}$")
        self.assertEqual(session.post.call_args.args, (kdniao_web.QUERY,))
