"""An HTTP proxy that serves the chat-completions request of the OpenAI API at Ollama's address with
fixed answers. The request and each answer are checked against the published types of the API. It
prints its port, then one line for each request."""

import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

from openai.types.chat import ChatCompletion
from openai.types.chat.completion_create_params import CompletionCreateParamsNonStreaming
from pydantic import TypeAdapter, ValidationError

ENDPOINT = "http://127.0.0.1:11434/v1/chat/completions"
REQUEST: TypeAdapter[CompletionCreateParamsNonStreaming] = TypeAdapter(CompletionCreateParamsNonStreaming)
COMPLETIONS = [
    ChatCompletion.model_validate(
        {
            "id": "chatcmpl-1",
            "object": "chat.completion",
            "created": 1790000000,
            "model": "deepseek-v4-pro:cloud",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
        },
        strict=True,
        extra="forbid",
    )
    for content in sys.argv[1:]
]


class ChatCompletions(BaseHTTPRequestHandler):
    answered = 0

    def do_POST(self) -> None:
        body = self.rfile.read(int(self.headers["Content-Length"]))
        try:
            assert self.path == ENDPOINT, self.path
            list(REQUEST.validate_json(body, extra="forbid")["messages"])
        except (AssertionError, ValidationError) as error:
            print("refused", repr(error), flush=True)
            self.send_error(400)
            return
        completion = COMPLETIONS[min(ChatCompletions.answered, len(COMPLETIONS) - 1)].model_dump_json(exclude_unset=True).encode()
        ChatCompletions.answered += 1
        print("answered", flush=True)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(completion)))
        self.end_headers()
        self.wfile.write(completion)


with HTTPServer(("127.0.0.1", 0), ChatCompletions) as server:
    print(server.server_port, flush=True)
    server.serve_forever()
