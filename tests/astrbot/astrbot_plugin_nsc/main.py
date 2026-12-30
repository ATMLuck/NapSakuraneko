"""Fixed reply for a dedicated NapSakuraneko test instance only."""
from astrbot.api import star
from astrbot.api.event import AstrMessageEvent, filter


class Main(star.Star):
    @filter.command("nsc")
    async def nsc(self, event: AstrMessageEvent):
        """Check the OneBot text round trip without a model."""
        if event.get_platform_id() != "napsakuraneko_c":
            return
        event.stop_event()
        yield event.plain_result("NS-C OK")
