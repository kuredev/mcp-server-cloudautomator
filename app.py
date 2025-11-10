import boto3
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.types import CallToolResult, Tool


def to_bedrock_tool(mcp_tools: list[Tool]) -> list[dict]:
    """
    MCPツールをBedrock Converse APIのツール形式に変換する

    Args:
        mcp_tools (list[Tool]): MCPツールのリスト

    Returns:
        list[dict]: Bedrock Converse API用のツール定義リスト
    """
    bedrock_tools = []

    for mcp_tool in mcp_tools:
        bedrock_tool = {
            "toolSpec": {
                "name": mcp_tool.name,
                "description": mcp_tool.description,
                "inputSchema": {"json": mcp_tool.inputSchema},
            }
        }

        bedrock_tools.append(bedrock_tool)

    return bedrock_tools


def to_bedrock_tool_result(tool_use_id: str, tool_result: CallToolResult) -> list[dict]:
    """
    MCPツールの実行結果をBedrock Converse APIのメッセージ形式に変換する

    Args:
        tool_use_id (str): ツール実行ID
        tool_result (CallToolResult): MCPツールの実行結果

    Returns:
        dict: Bedrock Converse API用のメッセージ
    """
    return {
        "role": "user",
        "content": [
            {
                "toolResult": {
                    "toolUseId": tool_use_id,
                    "content": [{"json": {"result": tool_result.content[0].text}}],
                }
            }
        ],
    }


async def main():
    bedrock_client = boto3.client(service_name="bedrock-runtime")

    server_params = StdioServerParameters(
        #
    )

    async with stdio_client(server=server_params) as (read_stream, write_stream):
        async with ClientSession(read_stream, write_stream) as session:
            # MCPサーバーへ接続（初期化）
            await session.initialize()

            # MCPサーバーからツール一覧を取得
            mcp_tools = await session.list_tools()

            # ツールの形式をConverse APIの形式に変換
            bedrock_tools = to_bedrock_tool(mcp_tools.tools)

            messages = [
                {"role": "user", "content": [{"text": "Cloud Automatorのジョブワークフロー作れる？構成するジョブは以下でお願い。最初のジョブID: 621962。後続ジョブは: 621963, 621964。他は適当に決めて作って。グループIDは694。"}]}
            ]

            while True:
                # Converse API呼び出し
                response = bedrock_client.converse(
                    modelId="anthropic.claude-3-5-sonnet-20241022-v2:0",
                    messages=messages,
                    toolConfig={"tools": bedrock_tools},
                )

                if response["stopReason"] not in ["tool_use"]:
                    print(response["output"]["message"]["content"][0]["text"])
                    break

                messages.append(response["output"]["message"])

                for content in response["output"]["message"]["content"]:
                    if "toolUse" in content:
                        # ツール実行（MCPサーバーで実行される）
                        tool_result = await session.call_tool(
                            name=content["toolUse"]["name"],
                            arguments=content["toolUse"]["input"],
                        )

                        messages.append(
                            to_bedrock_tool_result(
                                tool_use_id=content["toolUse"]["toolUseId"],
                                tool_result=tool_result,
                            )
                        )


if __name__ == "__main__":
    import asyncio

    asyncio.run(main())
