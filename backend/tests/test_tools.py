import asyncio
import json
from contextlib import aclosing

import httpx
import pytest

from modules.agent.run import run_agent
from modules.agent.tools import AgentTools, ToolResult, parse_time
from modules.frames import FrameJob, GrabResult
from modules.llm import ChatClient, LLMConfig
from modules.transcript import Segment, Transcript
from modules.video_source import ResolveError, ResolvedVideo, Stream
from modules.video_source.base import Comment, CommentPage

pytestmark = pytest.mark.usefixtures("classic_video_mode")


def video(streams=("https://v",)):
    return ResolvedVideo("bilibili", "BV1", "https://www.bilibili.com/video/BV1", "标题", 600.0,
                         [Stream(u, {}, f"s{i}") for i, u in enumerate(streams)])


class Resolver:
    def __init__(self, fail=False):
        self.fail, self.calls = fail, 0

    async def refresh(self, v):
        self.calls += 1
        if self.fail:
            raise ResolveError("local_file", "已删除")
        return video(("https://fresh",))


def make_job(tmp_path, v=None, resolver=None, statuses=("ok",) * 4):
    job = FrameJob("j", v or video(), resolver or Resolver(), tmp_path / "j", count=len(statuses))
    for slot, status in zip(job.slots, statuses):
        slot.status = status
        if status == "ok":
            job.frame_path(slot.index).write_bytes(b"jpg")
    job.transcript = Transcript("done", "", [Segment(10, 14, "今天聊体重"), Segment(250, 255, "体重保持在120斤以下"),
                                             Segment(400, 404, "我们来化眼妆")])
    return job


def grabber(ok_urls):
    calls = []

    async def grab(stream, t, out):
        calls.append((stream.url, t))
        if stream.url in ok_urls:
            out.write_bytes(b"jpg")
            return GrabResult(True)
        return GrabResult(False, "forbidden")
    grab.calls = calls
    return grab


def test_parse_time():
    assert parse_time(75) == 75 and parse_time("01:15") == 75 and parse_time("1:00:00") == 3600 and parse_time("x") is None


def test_search_and_read_transcript(tmp_path):
    tools = AgentTools(make_job(tmp_path))
    hits = asyncio.run(tools.run("search_transcript", {"query": "体重"}))
    assert hits.text.splitlines() == ["[00:10] 今天聊体重", "[04:10] 体重保持在120斤以下"] and hits.count == 2
    assert "没有找到" in asyncio.run(tools.run("search_transcript", {"query": "直播"})).text
    read = asyncio.run(tools.run("read_transcript", {"start": "04:00", "end": "07:00"}))
    assert read.count == 2 and read.text.startswith("[04:10]")
    assert asyncio.run(tools.run("nope", {})).error


def test_view_frames_grabs_then_refreshes_expired_addresses(tmp_path):
    job = make_job(tmp_path)
    grab = grabber({"https://fresh"})
    result = asyncio.run(AgentTools(job, grab=grab).run("view_frames", {"start": "02:00", "end": "03:00", "count": 3}))
    assert result.count == 3 and [label for label, _ in result.images] == ["画面 · 02:10", "画面 · 02:30", "画面 · 02:50"]
    assert job.resolver.calls == 1 and all(p.is_file() for _, p in result.images)
    # the timeline shows these frames too: exact seconds and where to fetch each one
    assert result.data["secs"] == [130.0, 150.0, 170.0]
    assert result.data["frames"] == [f"/api/link-jobs/{job.id}/extra/{p.name}" for _, p in result.images]


def test_view_frames_falls_back_to_sampled_frames(tmp_path):
    # An upload whose source was deleted: refresh fails, so the frames already sampled in range are used.
    job = make_job(tmp_path, video(streams=()), Resolver(fail=True))
    result = asyncio.run(AgentTools(job, grab=grabber(set())).run("view_frames", {"start": 0, "end": 200}))
    assert "已有的关键帧" in result.text and [label for label, _ in result.images] == ["画面 · 01:15"]
    assert "frames" not in result.data  # keyframes are on the timeline already


def sse(*chunks):
    return "".join(f"data: {json.dumps(c, ensure_ascii=False)}\n\n" for c in chunks) + "data: [DONE]\n\n"


def test_loop_runs_tool_and_answers(tmp_path):
    requests = []

    def handler(request):
        body = json.loads(request.content)
        requests.append(body)
        if len(requests) == 1:  # first round: ask for a transcript search, arguments split across chunks
            return httpx.Response(200, text=sse(
                {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "c1", "function": {"name": "search_transcript", "arguments": "{\"query\""}}]}}]},
                {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": ": \"体重\"}"}}]}, "finish_reason": "tool_calls"}]},
                {"choices": [], "usage": {"prompt_tokens": 100, "completion_tokens": 10}}))
        return httpx.Response(200, text=sse(
            {"choices": [{"delta": {"content": "在 [04:10] 她说体重保持在120斤以下。"}, "finish_reason": "stop"}]},
            {"choices": [], "usage": {"prompt_tokens": 150, "completion_tokens": 20}}))

    client = ChatClient(LLMConfig("https://api.deepseek.com", "deepseek-flash", "k"), transport=httpx.MockTransport(handler))

    async def go():
        return [e async for e in run_agent(make_job(tmp_path), client, "她什么时候提到体重？")]
    events = asyncio.run(go())

    assert "tools" in requests[0] and requests[0]["tools"][0]["function"]["name"] == "search_transcript"
    second = requests[1]["messages"]
    assert second[-2]["role"] == "assistant" and second[-2]["tool_calls"][0]["function"]["name"] == "search_transcript"
    assert second[-1] == {"role": "tool", "tool_call_id": "c1", "name": "search_transcript",
                          "content": "[00:10] 今天聊体重\n[04:10] 体重保持在120斤以下"}
    names = [e["tool_name"] for e in events if e["type"] == "tool_call.started"]
    assert names == ["frames.select", "transcript.read", "decision.intent", "decision.research_intent", "vision.deepseek-flash",
                     "transcript.search", "vision.deepseek-flash"]
    assert "".join(e["delta"] for e in events if e["type"] == "assistant.message.delta") == "在 [04:10] 她说体重保持在120斤以下。"
    assert events[-1]["type"] == "run.completed" and "调用工具 1 次" in events[-1]["summary"] and "输入 250" in events[-1]["summary"]


def client_with_tools(calls, requests):
    def handler(request):
        requests.append(json.loads(request.content))
        if len(requests) == 1:
            tool_calls = [
                {"index": i, "id": f"call-{i}", "type": "function",
                 "function": {"name": name, "arguments": json.dumps(args)}}
                for i, (name, args) in enumerate(calls)
            ]
            return httpx.Response(200, text=sse(
                {"choices": [{"delta": {"tool_calls": tool_calls}, "finish_reason": "tool_calls"}]},
            ))
        return httpx.Response(200, text=sse(
            {"choices": [{"delta": {"content": "整理完毕"}, "finish_reason": "stop"}]},
        ))

    return ChatClient(LLMConfig("https://api.deepseek.com", "deepseek-flash", "k"),
                      transport=httpx.MockTransport(handler))


def test_tool_round_reads_comment_pages_in_order(tmp_path):
    cursors = []

    class CommentsResolver(Resolver):
        audience = ("comments",)

        async def comments(self, video, sort, cursor):
            cursors.append(cursor)
            await asyncio.sleep(0)
            if cursor is None:
                return CommentPage([Comment("观众", "第一页内容")], 2, "p2")
            return CommentPage([Comment("观众", "第二页内容")], 2, None)

    job = make_job(tmp_path, resolver=CommentsResolver())
    requests = []
    client = client_with_tools([("read_comments", {"page": 1}), ("read_comments", {"page": 2})], requests)

    async def scenario():
        return [event async for event in run_agent(job, client, "读评论", web=False, papers=False)]

    events = asyncio.run(scenario())
    assert events[-1]["type"] == "run.completed"
    assert cursors == [None, "p2"]
    results = [m["content"] for m in requests[1]["messages"] if m["role"] == "tool"]
    assert "第一页内容" in results[0]
    assert "第二页内容" in results[1]


def test_tool_round_reuses_overlapping_frame_reads(tmp_path, monkeypatch):
    frame_targets = []

    async def grab(stream, timestamp, out):
        frame_targets.append(out)
        await asyncio.sleep(0)
        out.write_bytes(b"jpg")
        return GrabResult(True)

    monkeypatch.setattr("modules.agent.tools.grab_frame", grab)
    requests = []
    args = {"start": 24, "end": 24, "count": 1}
    client = client_with_tools([("view_frames", args), ("view_frames", args)], requests)
    job = make_job(tmp_path)

    async def scenario():
        return [event async for event in run_agent(job, client, "比较画面", web=False, papers=False)]

    events = asyncio.run(scenario())
    assert events[-1]["type"] == "run.completed"
    assert len(frame_targets) == 1
    observed = [event for event in events if event["type"] == "tool_call.output"
                and event["call_id"] in {"tool1", "tool2"}]
    assert [event["exit_code"] for event in observed] == [0, 0]
    assert observed[0]["data"]["frames"] == observed[1]["data"]["frames"]


@pytest.mark.parametrize("cancel", [True, False])
def test_independent_tools_stream_as_ready_and_keep_model_order(tmp_path, monkeypatch, cancel):
    requests = []
    client = client_with_tools([("search_transcript", {"query": "slow"}),
                                ("read_transcript", {})], requests)
    job = make_job(tmp_path)

    async def scenario():
        started, release, closed = asyncio.Event(), asyncio.Event(), asyncio.Event()

        async def run(self, name, args):
            if name == "read_transcript":
                await started.wait()
                return ToolResult("较快的结果", "已完成")
            started.set()
            try:
                await release.wait()
                return ToolResult("较慢的结果", "已完成")
            finally:
                closed.set()

        monkeypatch.setattr(AgentTools, "run", run)
        seen = []
        async with aclosing(run_agent(job, client, "视频说了什么", web=False, papers=False)) as events:
            async for event in events:
                if event["type"] == "tool_call.output" and event["call_id"] in {"tool1", "tool2"}:
                    seen.append(event["call_id"])
                    if event["call_id"] == "tool2":
                        if cancel:
                            break
                        release.set()
        assert closed.is_set()
        assert seen == (["tool2"] if cancel else ["tool2", "tool1"])

    asyncio.run(asyncio.wait_for(scenario(), timeout=6))
    if not cancel:
        results = [m["tool_call_id"] for m in requests[1]["messages"] if m["role"] == "tool"]
        assert results == ["call-0", "call-1"]


def test_last_round_has_no_tools(tmp_path, monkeypatch):
    monkeypatch.setenv("LLM_MAX_TOOL_ROUNDS", "1")
    requests = []

    def handler(request):
        requests.append(json.loads(request.content))
        if len(requests) == 1:
            return httpx.Response(200, text=sse({"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "c1", "function": {
                "name": "view_frames", "arguments": "{\"start\": \"02:00\", \"end\": \"03:00\", \"count\": 2}"}}]}}]}))
        return httpx.Response(200, text=sse({"choices": [{"delta": {"content": "好的"}, "finish_reason": "stop"}]}))

    client = ChatClient(LLMConfig("https://api.deepseek.com", "deepseek-flash", "k"), transport=httpx.MockTransport(handler))
    job = make_job(tmp_path)
    import modules.agent.tools as tools_module
    monkeypatch.setattr(tools_module, "grab_frame", grabber({"https://v"}))

    async def go():
        return [e async for e in run_agent(job, client, "q")]
    events = asyncio.run(go())
    assert len(requests) == 2 and "tools" not in requests[1]
    # the frames it asked for, then the reminder that no tools are left: answer in words
    images = [p for p in requests[1]["messages"][-2]["content"] if p["type"] == "image_url"]
    assert len(images) == 2 and events[-1]["type"] == "run.completed"
    assert requests[1]["messages"][-1]["content"].startswith("工具调用次数已经用完")


def test_asked_ranges():
    from modules.agent.run import asked_ranges
    assert asked_ranges("06:10 到 06:40 她在画什么") == [("06:10", "06:40")]
    assert asked_ranges("1:02:03-1:02:30 和 05:30 时") == [("1:02:03", "1:02:30"), ("320.0", "340.0")]
    assert asked_ranges("她提到了 MBTI 吗") == []


def test_narration_before_tools_stays_out_of_the_answer(tmp_path):
    requests = []

    def handler(request):
        requests.append(1)
        if len(requests) == 1:
            return httpx.Response(200, text=sse(
                {"choices": [{"delta": {"content": "我来查一下转写。"}}]},
                {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "c1", "function": {"name": "search_transcript", "arguments": "{\"query\": \"体重\"}"}}]}}]}))
        return httpx.Response(200, text=sse({"choices": [{"delta": {"content": "在 [04:10]。"}, "finish_reason": "stop"}]}))

    client = ChatClient(LLMConfig("https://api.deepseek.com", "deepseek-flash", "k"), transport=httpx.MockTransport(handler))

    async def go():
        return [e async for e in run_agent(make_job(tmp_path), client, "q")]
    events = asyncio.run(go())
    assert "".join(e["delta"] for e in events if e["type"] == "assistant.message.delta") == "在 [04:10]。"
    assert any(e["type"] == "progress.update" and e["step"] == "我来查一下转写。" for e in events)


def test_research_question_cannot_skip_the_lookup(tmp_path, monkeypatch):
    import modules.agent.web as web_module

    async def fake_search(query, limit=6):
        return [web_module.SearchResult("CMAJ 2012", "https://cmaj.ca/x", "85 drugs")]
    monkeypatch.setattr(web_module, "search", fake_search)
    requests = []

    def handler(request):
        body = json.loads(request.content)
        requests.append(body)
        if len(requests) == 1:  # answers from memory, claiming to have searched
            return httpx.Response(200, text=sse({"choices": [{"delta": {"content": "我查了资料，" * 20}, "finish_reason": "stop"}]}))
        if len(requests) == 2:
            return httpx.Response(200, text=sse({"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "c1", "function": {
                "name": "web_search", "arguments": "{\"query\": \"grapefruit 85 drugs\"}"}}]}}]}))
        return httpx.Response(200, text=sse({"choices": [{"delta": {"content": "出处是 CMAJ 2012（https://cmaj.ca/x）。"}, "finish_reason": "stop"}]}))

    client = ChatClient(LLMConfig("https://api.deepseek.com", "deepseek-flash", "k"), transport=httpx.MockTransport(handler))

    async def go():
        return [e async for e in run_agent(make_job(tmp_path), client, "85 种药物这个说法可靠吗？帮我上网核实一下")]
    events = asyncio.run(go())
    answer = "".join(e["delta"] for e in events if e["type"] == "assistant.message.delta")
    assert answer == "出处是 CMAJ 2012（https://cmaj.ca/x）。"  # the unresearched first answer never reached the user
    assert requests[1]["messages"][-1]["content"].startswith("你还没有调用")
    assert any(e["type"] == "tool_call.started" and e["tool_name"] == "web.search" for e in events)


def test_tool_markup_written_out_in_the_final_round_is_not_shown_and_asked_again(tmp_path, monkeypatch):
    monkeypatch.setenv("LLM_MAX_TOOL_ROUNDS", "0")
    requests = []
    leak = "<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name=\"fetch_page\">\n<｜｜DSML｜｜ parameter name=\"url\">https://x</｜｜DSML｜｜ parameter>"

    def handler(request):
        requests.append(json.loads(request.content))
        text = leak if len(requests) == 1 else "视频在 01:24 点了「报表布局」。"
        return httpx.Response(200, text=sse({"choices": [{"delta": {"content": text}, "finish_reason": "stop"}]}))

    client = ChatClient(LLMConfig("https://api.deepseek.com", "deepseek-flash", "k"), transport=httpx.MockTransport(handler))

    async def go():
        return [e async for e in run_agent(make_job(tmp_path), client, "q")]
    events = asyncio.run(go())
    answer = "".join(e["delta"] for e in events if e["type"] == "assistant.message.delta")
    assert "DSML" not in answer and answer == "视频在 01:24 点了「报表布局」。"
    assert len(requests) == 2 and requests[1]["messages"][-1]["content"].startswith("工具调用次数已经用完")


def test_sharp_reads_at_once_share_one_refresh(tmp_path, monkeypatch):
    # Step pictures are read four at a time; on a restored session every address has expired. Before, the
    # first read refreshed and the other three gave up (live: 1 of 42 pictures).
    class Slow(Resolver):
        async def refresh(self, v):
            await asyncio.sleep(0.02)
            return await super().refresh(v)

    job = make_job(tmp_path, resolver=Slow())
    grab = grabber({"https://fresh"})

    async def grab_frame(stream, t, out, width=640):
        return await grab(stream, t, out)
    monkeypatch.setattr("modules.agent.tools.grab_frame", grab_frame)
    tools = AgentTools(job)

    async def go():
        return await asyncio.gather(*(tools.sharp(t, tmp_path / f"{t}.jpg", 1600) for t in (5, 9, 13, 17)))
    assert asyncio.run(go()) == [True] * 4 and job.resolver.calls == 1
