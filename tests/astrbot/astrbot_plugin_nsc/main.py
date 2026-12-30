"""Fixed reply for a dedicated NapSakuraneko test instance only."""
import asyncio
from pathlib import Path

from astrbot.api import star
from astrbot.api.message_components import Image
from astrbot.api.event import AstrMessageEvent, filter
from astrbot.core.utils.astrbot_path import get_astrbot_temp_path


class Main(star.Star):
    @filter.event_message_type(filter.EventMessageType.ALL)
    async def image_test(self, event: AstrMessageEvent):
        """Resolve an actual Image component and let the adapter serialize it back."""
        if event.get_platform_id() != "napsakuraneko_c":
            return
        pictures = [part for part in event.get_messages() if isinstance(part, Image)]
        if len(pictures) != 1:
            return
        try:
            version = await event.bot.call_action("get_version_info")
            if version.get("ns_image_test") is not True:
                return
            event.stop_event()
            picture = pictures[0]
            # AstrBot may have already materialized the data URI. Only read
            # the event's original inline data or its own managed temp file.
            ref = picture.url or ""
            if not ref.startswith(("data:image/png;base64,", "data:image/jpeg;base64,")):
                path = Path(ref)
                if not path.is_absolute() or not path.resolve().is_relative_to(Path(get_astrbot_temp_path()).resolve()):
                    return
                event.track_temporary_local_file(str(path))
            yield event.chain_result([Image.fromBase64(await picture.convert_to_base64())])
        except Exception:
            return

    @filter.command("nsc")
    async def nsc(self, event: AstrMessageEvent):
        """Check the OneBot text round trip without a model."""
        if event.get_platform_id() != "napsakuraneko_c":
            return
        event.stop_event()
        yield event.plain_result("NS-C OK")

    @filter.command("nsd")
    async def nsd(self, event: AstrMessageEvent, label: str):
        """Distinguish consecutive, ordered text replies on the test platform."""
        if event.get_platform_id() != "napsakuraneko_c" or label not in {"p1", "p2", "g1"}:
            return
        event.stop_event()
        yield event.plain_result(f"NS-D {label}")

    @filter.command("nsx")
    async def nsx(self, event: AstrMessageEvent, label: str):
        """The dedicated feature overlay enforces sender, target, source and single use."""
        if event.get_platform_id() != "napsakuraneko_c" or label not in {"info", "at", "quote", "recall"}:
            return
        event.stop_event()
        call = event.bot.call_action
        sender = str(event.get_sender_id())
        group = event.get_group_id()
        if not group and label != "quote":
            return
        try:
            version = await call("get_version_info")
            if version.get("ns_feature_test") is not True:
                return
            if label == "info":
                for user in (event.get_self_id(), sender):
                    await call("get_group_member_info", group_id=int(group), user_id=int(user), no_cache=True)
                return
            if label == "at":
                parts = [{"type": "at", "data": {"qq": sender}},
                         {"type": "text", "data": {"text": " NS-D AT"}}]
            elif label == "quote":
                source = str(event.message_obj.message_id)
                parts = [{"type": "reply", "data": {"id": source}},
                         {"type": "text", "data": {"text": "NS-D QUOTE"}}]
            else:
                parts = [{"type": "text", "data": {"text": "NS-D RECALL"}}]
            if group:
                result = await call("send_group_msg", group_id=int(group), message=parts)
            else:
                result = await call("send_private_msg", user_id=int(sender), message=parts)
            if label == "recall":
                message_id = result["message_id"]
                await asyncio.sleep(5)
                await call("delete_msg", message_id=message_id)
        except Exception:
            # Never echo action parameters, log private frames or retry a mutation.
            return
