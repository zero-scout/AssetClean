#include "AssetCleanMcpServer.h"
#include "AssetCleanCoreMath.h"
#include "AssetCleanPsdBridge.h"
#include "AssetCleanUmgImporter.h"
#include "AssetCleanUmgSkin.h"

#include "AssetRegistry/AssetRegistryModule.h"
#include "Async/Async.h"
#include "HAL/Event.h"
#include "HAL/FileManager.h"
#include "HAL/PlatformProcess.h"
#include "HAL/RunnableThread.h"
#include "Interfaces/IPv4/IPv4Address.h"
#include "Interfaces/IPv4/IPv4Endpoint.h"
#include "Misc/EngineVersion.h"
#include "Misc/FileHelper.h"
#include "Misc/Guid.h"
#include "Misc/Paths.h"
#include "Modules/ModuleManager.h"
#include "SocketSubsystem.h"
#include "Sockets.h"
#include "WidgetBlueprint.h"

namespace
{
std::string ToUtf8(const FString& S)
{
	FTCHARToUTF8 Conv(*S);
	return std::string(Conv.Get(), static_cast<size_t>(Conv.Length()));
}

FString FromUtf8(const std::string& S)
{
	return UTF8_TO_TCHAR(S.c_str());
}

TSharedRef<FJsonObject> MakeProp(const FString& Type)
{
	TSharedRef<FJsonObject> Obj = MakeShared<FJsonObject>();
	Obj->SetStringField(TEXT("type"), Type);
	return Obj;
}

TSharedRef<FJsonObject> MakeToolDef(
	const FString& Name,
	const FString& Desc,
	const TMap<FString, FString>& PropTypes,
	const TArray<FString>& Required,
	bool bReadOnly,
	bool bDestructive)
{
	TSharedRef<FJsonObject> PropsObj = MakeShared<FJsonObject>();
	for (const TPair<FString, FString>& Pair : PropTypes)
	{
		PropsObj->SetObjectField(Pair.Key, MakeProp(Pair.Value));
	}

	TArray<TSharedPtr<FJsonValue>> ReqArr;
	for (const FString& R : Required)
	{
		ReqArr.Add(MakeShared<FJsonValueString>(R));
	}

	TSharedRef<FJsonObject> Schema = MakeShared<FJsonObject>();
	Schema->SetStringField(TEXT("type"), TEXT("object"));
	Schema->SetObjectField(TEXT("properties"), PropsObj);
	Schema->SetArrayField(TEXT("required"), ReqArr);

	TSharedRef<FJsonObject> Ann = MakeShared<FJsonObject>();
	Ann->SetBoolField(TEXT("readOnlyHint"), bReadOnly);
	Ann->SetBoolField(TEXT("destructiveHint"), bDestructive);

	TSharedRef<FJsonObject> Def = MakeShared<FJsonObject>();
	Def->SetStringField(TEXT("name"), Name);
	Def->SetStringField(TEXT("title"), Name);
	Def->SetStringField(TEXT("description"), Desc);
	Def->SetObjectField(TEXT("inputSchema"), Schema);
	Def->SetObjectField(TEXT("annotations"), Ann);
	return Def;
}

bool SendAllBytes(FSocket* Socket, const uint8* Data, int32 TotalLen)
{
	int32 SentTotal = 0;
	while (SentTotal < TotalLen)
	{
		int32 BytesSent = 0;
		if (!Socket->Send(Data + SentTotal, TotalLen - SentTotal, BytesSent) || BytesSent <= 0)
		{
			return false;
		}
		SentTotal += BytesSent;
	}
	return true;
}

} // namespace

FAssetCleanMcpServer& FAssetCleanMcpServer::Get()
{
	static FAssetCleanMcpServer Instance;
	return Instance;
}

FAssetCleanMcpServer::~FAssetCleanMcpServer()
{
	StopServer(false);
}

FString FAssetCleanMcpServer::GetProjectRoot() const
{
	return FPaths::ConvertRelativePathToFull(FPaths::ProjectDir());
}

FString FAssetCleanMcpServer::GetProjectIdentity() const
{
	const FString Root = ProjectPath.IsEmpty() ? GetProjectRoot() : ProjectPath;
#if PLATFORM_WINDOWS
	const bool bCaseInsensitive = true;
#else
	const bool bCaseInsensitive = false;
#endif
	return FromUtf8(AssetCleanCore::ComputeProjectIdentity(ToUtf8(Root), bCaseInsensitive));
}

FString FAssetCleanMcpServer::GetUrl() const
{
	const FString Id = Identity.IsEmpty() ? GetProjectIdentity() : Identity;
	const int32 Port = IsRunning() ? BoundPort : AssetCleanCore::ComputeMcpPort(ToUtf8(Id));
	return FString::Printf(TEXT("http://127.0.0.1:%d/mcp/project/%s/"), Port, *Id);
}

FString FAssetCleanMcpServer::GetConfigFilePath() const
{
	return FPaths::ConvertRelativePathToFull(FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("Config"), TEXT("AssetCleanMcp.json")));
}

bool FAssetCleanMcpServer::LoadEnabledSetting() const
{
	FString JsonText;
	if (!FFileHelper::LoadFileToString(JsonText, *GetConfigFilePath()))
	{
		return false;
	}
	FString Err;
	TSharedPtr<FJsonObject> Obj = FAssetCleanPsdBridge::ParseJsonObject(JsonText, Err);
	bool bEnabled = false;
	return Obj.IsValid() && Obj->TryGetBoolField(TEXT("enabled"), bEnabled) && bEnabled;
}

void FAssetCleanMcpServer::SaveEnabledSetting(bool bEnabled, int32 PortOverride) const
{
	const FString CfgPath = GetConfigFilePath();
	TSharedPtr<FJsonObject> Obj = MakeShared<FJsonObject>();
	FString Existing;
	if (FFileHelper::LoadFileToString(Existing, *CfgPath))
	{
		FString Err;
		if (TSharedPtr<FJsonObject> Parsed = FAssetCleanPsdBridge::ParseJsonObject(Existing, Err))
		{
			Obj = Parsed;
		}
	}
	Obj->SetBoolField(TEXT("enabled"), bEnabled);
	if (PortOverride > 0)
	{
		Obj->SetNumberField(TEXT("port"), PortOverride);
	}
	IFileManager::Get().MakeDirectory(*FPaths::GetPath(CfgPath), true);
	FFileHelper::SaveStringToFile(
		FAssetCleanPsdBridge::SerializeJson(Obj.ToSharedRef(), true) + TEXT("\n"),
		*CfgPath,
		FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
}

bool FAssetCleanMcpServer::WriteClientConfig(const FString& ClientName, FString& OutFilePath, FString& OutError) const
{
	const FString Root = GetProjectRoot();
	OutFilePath = ClientName.Equals(TEXT("cursor"), ESearchCase::IgnoreCase)
		? FPaths::Combine(Root, TEXT(".cursor"), TEXT("mcp.json"))
		: FPaths::Combine(Root, TEXT(".mcp.json"));

	TSharedPtr<FJsonObject> RootObj = MakeShared<FJsonObject>();
	if (FPaths::FileExists(OutFilePath))
	{
		FString Existing;
		if (FFileHelper::LoadFileToString(Existing, *OutFilePath))
		{
			FString ParseErr;
			if (TSharedPtr<FJsonObject> Parsed = FAssetCleanPsdBridge::ParseJsonObject(Existing, ParseErr))
			{
				RootObj = Parsed;
			}
		}
	}

	TSharedPtr<FJsonObject> ServersObj;
	const TSharedPtr<FJsonObject>* ExistingServers = nullptr;
	if (RootObj->TryGetObjectField(TEXT("mcpServers"), ExistingServers) && ExistingServers && ExistingServers->IsValid())
	{
		ServersObj = *ExistingServers;
	}
	else
	{
		ServersObj = MakeShared<FJsonObject>();
	}

	TSharedRef<FJsonObject> Entry = MakeShared<FJsonObject>();
	if (!ClientName.Equals(TEXT("cursor"), ESearchCase::IgnoreCase))
	{
		Entry->SetStringField(TEXT("type"), TEXT("http"));
	}
	Entry->SetStringField(TEXT("url"), GetUrl());
	ServersObj->SetObjectField(ServerNameKey, Entry);
	RootObj->SetObjectField(TEXT("mcpServers"), ServersObj);

	IFileManager::Get().MakeDirectory(*FPaths::GetPath(OutFilePath), true);
	if (!FFileHelper::SaveStringToFile(
			FAssetCleanPsdBridge::SerializeJson(RootObj.ToSharedRef(), true) + TEXT("\n"),
			*OutFilePath,
			FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM))
	{
		OutError = FString::Printf(TEXT("写入配置文件失败：%s"), *OutFilePath);
		return false;
	}
	return true;
}

bool FAssetCleanMcpServer::Start(bool bRemember, int32 RequestedPort, FString* OutError)
{
	if (IsRunning())
	{
		return true;
	}

	ISocketSubsystem* SocketSub = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM);
	if (!SocketSub)
	{
		if (OutError) *OutError = TEXT("SocketSubsystem 不可用");
		return false;
	}

	ProjectPath = GetProjectRoot();
	Identity = GetProjectIdentity();
	InstanceId = FGuid::NewGuid().ToString(EGuidFormats::Digits);
	const int32 BasePort = RequestedPort > 0 ? RequestedPort : AssetCleanCore::ComputeMcpPort(ToUtf8(Identity));

	FSocket* BoundSocket = nullptr;
	int32 ChosenPort = BasePort;
	for (int32 Offset = 0; Offset <= 20; ++Offset)
	{
		const int32 Candidate = BasePort + Offset;
		FSocket* Sock = SocketSub->CreateSocket(NAME_Stream, TEXT("AssetCleanUnrealMcp"), false);
		if (!Sock)
		{
			continue;
		}
		Sock->SetReuseAddr(true);
		Sock->SetNonBlocking(false);

		FIPv4Endpoint LoopbackEndpoint(FIPv4Address::InternalLoopback, static_cast<uint16>(Candidate));
		TSharedRef<FInternetAddr> Addr = LoopbackEndpoint.ToInternetAddr();
		if (Sock->Bind(*Addr) && Sock->Listen(16))
		{
			BoundSocket = Sock;
			ChosenPort = Candidate;
			break;
		}
		Sock->Close();
		SocketSub->DestroySocket(Sock);
	}

	if (!BoundSocket)
	{
		if (OutError) *OutError = TEXT("无法绑定本机 127.0.0.1 MCP 端口（20000+）");
		return false;
	}

	ListenSocket = BoundSocket;
	BoundPort = ChosenPort;
	bStopRequested.Store(false);
	bRunning.Store(true);

	WorkerThread = FRunnableThread::Create(this, TEXT("AssetCleanUnrealMcpThread"), 0, TPri_Normal);
	if (bRemember)
	{
		SaveEnabledSetting(true, BoundPort);
	}
	UE_LOG(LogTemp, Log, TEXT("[AssetClean MCP] Listening on %s"), *GetUrl());
	return true;
}

void FAssetCleanMcpServer::Stop()
{
	bStopRequested.Store(true);
	if (ListenSocket)
	{
		ListenSocket->Close();
	}
}

void FAssetCleanMcpServer::StopServer(bool bRemember)
{
	bStopRequested.Store(true);
	bRunning.Store(false);

	if (ListenSocket)
	{
		ListenSocket->Close();
	}
	if (WorkerThread)
	{
		WorkerThread->WaitForCompletion();
		delete WorkerThread;
		WorkerThread = nullptr;
	}
	if (ListenSocket)
	{
		if (ISocketSubsystem* SocketSub = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM))
		{
			SocketSub->DestroySocket(ListenSocket);
		}
		ListenSocket = nullptr;
	}
	if (bRemember)
	{
		SaveEnabledSetting(false);
	}
}

uint32 FAssetCleanMcpServer::Run()
{
	while (!bStopRequested.Load() && ListenSocket != nullptr)
	{
		bool bHasPending = false;
		if (ListenSocket->WaitForPendingConnection(bHasPending, FTimespan::FromMilliseconds(100)) && bHasPending)
		{
			FSocket* Client = ListenSocket->Accept(TEXT("AssetCleanMcpClient"));
			if (Client)
			{
				HandleClientSocket(Client);
				Client->Close();
				if (ISocketSubsystem* SocketSub = ISocketSubsystem::Get(PLATFORM_SOCKETSUBSYSTEM))
				{
					SocketSub->DestroySocket(Client);
				}
			}
		}
	}
	bRunning.Store(false);
	return 0;
}

void FAssetCleanMcpServer::SendHttpResponse(
	FSocket* ClientSocket,
	int32 StatusCode,
	const FString& StatusText,
	const FString& BodyUtf8,
	bool bIncludeBody)
{
	const std::string BodyBytes = bIncludeBody ? ToUtf8(BodyUtf8) : std::string();
	const FString HeaderStr = FString::Printf(
		TEXT("HTTP/1.1 %d %s\r\nContent-Type: application/json; charset=utf-8\r\nMCP-Protocol-Version: %s\r\nContent-Length: %d\r\nConnection: close\r\n\r\n"),
		StatusCode,
		*StatusText,
		ProtocolVersion,
		static_cast<int32>(BodyBytes.size()));
	const std::string HeaderBytes = ToUtf8(HeaderStr);
	SendAllBytes(ClientSocket, reinterpret_cast<const uint8*>(HeaderBytes.data()), static_cast<int32>(HeaderBytes.size()));
	if (bIncludeBody && !BodyBytes.empty())
	{
		SendAllBytes(ClientSocket, reinterpret_cast<const uint8*>(BodyBytes.data()), static_cast<int32>(BodyBytes.size()));
	}
}

TSharedRef<FJsonObject> FAssetCleanMcpServer::BuildContextObject() const
{
	TSharedRef<FJsonObject> Ctx = MakeShared<FJsonObject>();
	Ctx->SetStringField(TEXT("project_id"), Identity);
	Ctx->SetStringField(TEXT("project_path"), ProjectPath);
	Ctx->SetStringField(TEXT("instance_id"), InstanceId);
	Ctx->SetStringField(TEXT("expected_context"), Identity + TEXT(":") + InstanceId);
	return Ctx;
}

void FAssetCleanMcpServer::HandleClientSocket(FSocket* ClientSocket)
{
	std::string RawRequest;
	uint8 Buf[8192];
	int64 ExpectedContentLen = -1;
	size_t HeaderEndPos = std::string::npos;
	constexpr int64 MaxRequestBytes = 8 * 1024 * 1024;
	bool bPayloadTooLarge = false;

	const double StartSec = FPlatformTime::Seconds();
	while ((FPlatformTime::Seconds() - StartSec) < 5.0)
	{
		uint32 Pending = 0;
		if (ClientSocket->HasPendingData(Pending) && Pending > 0)
		{
			int32 BytesRead = 0;
			if (!ClientSocket->Recv(Buf, sizeof(Buf), BytesRead) || BytesRead <= 0)
			{
				break;
			}
			RawRequest.append(reinterpret_cast<const char*>(Buf), static_cast<size_t>(BytesRead));
			if (static_cast<int64>(RawRequest.size()) > MaxRequestBytes)
			{
				bPayloadTooLarge = true;
				break;
			}
			if (HeaderEndPos == std::string::npos)
			{
				HeaderEndPos = RawRequest.find("\r\n\r\n");
				if (HeaderEndPos != std::string::npos)
				{
					const AssetCleanCore::FHttpParsedRequest Preview = AssetCleanCore::ParseHttpRequestFrame(RawRequest);
					auto It = Preview.HeadersLower.find("content-length");
					if (It != Preview.HeadersLower.end())
					{
						// 使用 64 位解析并校验范围，防止 std::atoi 有符号 32 位溢出或负值绕过（AUDIT-P2-17）
						const int64 ParsedLen = FCString::Atoi64(UTF8_TO_TCHAR(It->second.c_str()));
						if (ParsedLen < 0 || ParsedLen > MaxRequestBytes)
						{
							bPayloadTooLarge = true;
							break;
						}
						ExpectedContentLen = ParsedLen;
					}
					else
					{
						ExpectedContentLen = 0;
					}
				}
			}
			if (HeaderEndPos != std::string::npos)
			{
				const int64 BodyLen = static_cast<int64>(RawRequest.size() - (HeaderEndPos + 4));
				if (BodyLen >= ExpectedContentLen)
				{
					break;
				}
			}
		}
		else
		{
			if (HeaderEndPos != std::string::npos && ExpectedContentLen <= 0)
			{
				break;
			}
			FPlatformProcess::Sleep(0.005f);
		}
	}

	if (bPayloadTooLarge)
	{
		SendHttpResponse(ClientSocket, 413, TEXT("Payload Too Large"), TEXT("{\"error\":\"PAYLOAD_TOO_LARGE\"}"));
		return;
	}

	const AssetCleanCore::FHttpParsedRequest Req = AssetCleanCore::ParseHttpRequestFrame(RawRequest);
	if (!Req.bValid)
	{
		SendHttpResponse(ClientSocket, 400, TEXT("Bad Request"), TEXT("{\"error\":\"BAD_HTTP_REQUEST\"}"));
		return;
	}

	std::string OriginVal;
	if (auto It = Req.HeadersLower.find("origin"); It != Req.HeadersLower.end())
	{
		OriginVal = It->second;
	}
	std::string HostVal;
	if (auto It = Req.HeadersLower.find("host"); It != Req.HeadersLower.end())
	{
		HostVal = It->second;
	}

	const AssetCleanCore::FMcpRouteDecision Route = AssetCleanCore::EvaluateMcpRoute(
		Req.Method,
		Req.Path,
		OriginVal,
		ToUtf8(Identity),
		HostVal,
		BoundPort);

	if (Route.Kind == AssetCleanCore::EMcpRouteKind::ForbiddenOrigin)
	{
		SendHttpResponse(ClientSocket, 403, TEXT("Forbidden"), TEXT("{\"error\":\"Forbidden: invalid Origin header\"}"));
		return;
	}
	if (Route.Kind == AssetCleanCore::EMcpRouteKind::ForbiddenHost)
	{
		SendHttpResponse(ClientSocket, 403, TEXT("Forbidden"), TEXT("{\"error\":\"Forbidden: invalid Host header\"}"));
		return;
	}
	if (Route.Kind == AssetCleanCore::EMcpRouteKind::ProjectMismatch)
	{
		SendHttpResponse(ClientSocket, 409, TEXT("Conflict"), TEXT("{\"error\":\"PROJECT_CONTEXT_MISMATCH\"}"));
		return;
	}
	if (Route.Kind == AssetCleanCore::EMcpRouteKind::NotFound)
	{
		SendHttpResponse(ClientSocket, 404, TEXT("Not Found"), TEXT("{\"error\":\"ENDPOINT_NOT_FOUND\"}"));
		return;
	}
	if (Route.Kind == AssetCleanCore::EMcpRouteKind::MethodNotAllowedSse)
	{
		SendHttpResponse(ClientSocket, 405, TEXT("Method Not Allowed"), TEXT("{\"error\":\"Method Not Allowed: SSE streams are not supported\"}"));
		return;
	}
	if (Route.Kind == AssetCleanCore::EMcpRouteKind::MethodNotAllowed)
	{
		SendHttpResponse(ClientSocket, 405, TEXT("Method Not Allowed"), TEXT("{\"error\":\"Method Not Allowed\"}"));
		return;
	}

	if (Route.Kind == AssetCleanCore::EMcpRouteKind::Health)
	{
		TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
		Out->SetBoolField(TEXT("ok"), true);
		Out->SetStringField(TEXT("name"), TEXT("AssetClean Unreal Engine UMG"));
		Out->SetStringField(TEXT("projectIdentity"), Identity);
		Out->SetObjectField(TEXT("context"), BuildContextObject());
		SendHttpResponse(ClientSocket, 200, TEXT("OK"), FAssetCleanPsdBridge::SerializeJson(Out));
		return;
	}

	if (Route.Kind == AssetCleanCore::EMcpRouteKind::Tools)
	{
		TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
		Out->SetBoolField(TEXT("ok"), true);
		Out->SetArrayField(TEXT("tools"), BuildToolDefinitions());
		SendHttpResponse(ClientSocket, 200, TEXT("OK"), FAssetCleanPsdBridge::SerializeJson(Out));
		return;
	}

	// JSON-RPC 2.0 MCP POST
	FString ParseErr;
	TSharedPtr<FJsonObject> Rpc = FAssetCleanPsdBridge::ParseJsonObject(FromUtf8(Req.Body), ParseErr);
	if (!Rpc.IsValid())
	{
		SendHttpResponse(ClientSocket, 400, TEXT("Bad Request"), TEXT("{\"error\":\"INVALID_JSON\"}"));
		return;
	}

	FString Method;
	Rpc->TryGetStringField(TEXT("method"), Method);
	TSharedPtr<FJsonValue> RpcId = Rpc->TryGetField(TEXT("id"));

	if (Method.StartsWith(TEXT("notifications/")))
	{
		SendHttpResponse(ClientSocket, 202, TEXT("Accepted"), TEXT(""), false);
		return;
	}

	auto SendRpcResult = [&](const TSharedRef<FJsonObject>& ResultObj) {
		TSharedRef<FJsonObject> Env = MakeShared<FJsonObject>();
		Env->SetStringField(TEXT("jsonrpc"), TEXT("2.0"));
		if (RpcId.IsValid()) Env->SetField(TEXT("id"), RpcId);
		Env->SetObjectField(TEXT("result"), ResultObj);
		SendHttpResponse(ClientSocket, 200, TEXT("OK"), FAssetCleanPsdBridge::SerializeJson(Env));
	};

	auto SendRpcError = [&](int32 Code, const FString& Message) {
		TSharedRef<FJsonObject> ErrObj = MakeShared<FJsonObject>();
		ErrObj->SetNumberField(TEXT("code"), Code);
		ErrObj->SetStringField(TEXT("message"), Message);
		TSharedRef<FJsonObject> Env = MakeShared<FJsonObject>();
		Env->SetStringField(TEXT("jsonrpc"), TEXT("2.0"));
		if (RpcId.IsValid()) Env->SetField(TEXT("id"), RpcId);
		Env->SetObjectField(TEXT("error"), ErrObj);
		SendHttpResponse(ClientSocket, 200, TEXT("OK"), FAssetCleanPsdBridge::SerializeJson(Env));
	};

	if (Method == TEXT("initialize"))
	{
		TSharedRef<FJsonObject> ServerInfo = MakeShared<FJsonObject>();
		ServerInfo->SetStringField(TEXT("name"), TEXT("AssetClean Unreal - ") + FPaths::GetCleanFilename(FPaths::GetPath(ProjectPath + TEXT("/"))));
		ServerInfo->SetStringField(TEXT("version"), TEXT("0.5.0"));

		TSharedRef<FJsonObject> Funplay = MakeShared<FJsonObject>();
		Funplay->SetStringField(TEXT("server"), ServerNameKey);
		Funplay->SetStringField(TEXT("projectIdentity"), Identity);
		Funplay->SetNumberField(TEXT("routingVersion"), 1);
		Funplay->SetObjectField(TEXT("context"), BuildContextObject());

		TSharedRef<FJsonObject> Caps = MakeShared<FJsonObject>();
		Caps->SetObjectField(TEXT("tools"), MakeShared<FJsonObject>());
		Caps->SetObjectField(TEXT("resources"), MakeShared<FJsonObject>());

		TSharedRef<FJsonObject> Res = MakeShared<FJsonObject>();
		Res->SetStringField(TEXT("protocolVersion"), ProtocolVersion);
		Res->SetObjectField(TEXT("serverInfo"), ServerInfo);
		Res->SetObjectField(TEXT("funplay"), Funplay);
		Res->SetObjectField(TEXT("capabilities"), Caps);
		Res->SetStringField(TEXT("instructions"), TEXT("AssetClean Unreal Engine UMG MCP tools for ") + ProjectPath);
		SendRpcResult(Res);
		return;
	}

	if (Method == TEXT("tools/list"))
	{
		TSharedRef<FJsonObject> Res = MakeShared<FJsonObject>();
		Res->SetArrayField(TEXT("tools"), BuildToolDefinitions());
		SendRpcResult(Res);
		return;
	}

	if (Method == TEXT("resources/list"))
	{
		TArray<TSharedPtr<FJsonValue>> Resources;
		auto AddRes = [&](const FString& Uri, const FString& Name, const FString& Title) {
			TSharedRef<FJsonObject> R = MakeShared<FJsonObject>();
			R->SetStringField(TEXT("uri"), Uri);
			R->SetStringField(TEXT("name"), Name);
			R->SetStringField(TEXT("title"), Title);
			R->SetStringField(TEXT("mimeType"), TEXT("text/markdown"));
			Resources.Add(MakeShared<FJsonValueObject>(R));
		};
		AddRes(TEXT("assetclean-unreal://docs/psd-naming"), TEXT("psd-naming"), TEXT("PSD 图层命名规范"));
		AddRes(TEXT("assetclean-unreal://docs/skin"), TEXT("skin"), TEXT("换皮回流指南"));

		TSharedRef<FJsonObject> Res = MakeShared<FJsonObject>();
		Res->SetArrayField(TEXT("resources"), Resources);
		SendRpcResult(Res);
		return;
	}

	if (Method == TEXT("resources/read"))
	{
		FString Uri;
		const TSharedPtr<FJsonObject>* ParamsPtr = nullptr;
		if (Rpc->TryGetObjectField(TEXT("params"), ParamsPtr) && ParamsPtr && ParamsPtr->IsValid())
		{
			(*ParamsPtr)->TryGetStringField(TEXT("uri"), Uri);
		}
		const FString DocFile = Uri.EndsWith(TEXT("skin")) ? TEXT("skin.md") : TEXT("psd-naming.md");
		const FString DocPath = FPaths::Combine(FAssetCleanPsdBridge::GetDocsDir(), DocFile);
		FString DocText = TEXT("# ") + DocFile;
		if (FPaths::FileExists(DocPath))
		{
			FFileHelper::LoadFileToString(DocText, *DocPath);
		}
		TSharedRef<FJsonObject> Entry = MakeShared<FJsonObject>();
		Entry->SetStringField(TEXT("uri"), Uri);
		Entry->SetStringField(TEXT("mimeType"), TEXT("text/markdown"));
		Entry->SetStringField(TEXT("text"), DocText);

		TArray<TSharedPtr<FJsonValue>> Contents;
		Contents.Add(MakeShared<FJsonValueObject>(Entry));
		TSharedRef<FJsonObject> Res = MakeShared<FJsonObject>();
		Res->SetArrayField(TEXT("contents"), Contents);
		SendRpcResult(Res);
		return;
	}

	if (Method == TEXT("tools/call"))
	{
		FString ToolName;
		TSharedPtr<FJsonObject> ToolArgs = MakeShared<FJsonObject>();
		const TSharedPtr<FJsonObject>* ParamsPtr = nullptr;
		if (Rpc->TryGetObjectField(TEXT("params"), ParamsPtr) && ParamsPtr && ParamsPtr->IsValid())
		{
			(*ParamsPtr)->TryGetStringField(TEXT("name"), ToolName);
			const TSharedPtr<FJsonObject>* ArgsPtr = nullptr;
			if ((*ParamsPtr)->TryGetObjectField(TEXT("arguments"), ArgsPtr) && ArgsPtr && ArgsPtr->IsValid())
			{
				ToolArgs = *ArgsPtr;
			}
		}

		if (!Route.bScoped && !IsReadOnlyTool(ToolName))
		{
			FString Expected;
			ToolArgs->TryGetStringField(TEXT("expected_context"), Expected);
			if (Expected != (Identity + TEXT(":") + InstanceId))
			{
				SendRpcError(-32001, TEXT("PROJECT_CONTEXT_REQUIRED"));
				return;
			}
		}

		TSharedRef<FJsonObject> ToolResult = ExecuteToolOnGameThread(ToolName, ToolArgs);
		SendRpcResult(ToolResult);
		return;
	}

	SendRpcError(-32601, TEXT("Method not found: ") + Method);
}

bool FAssetCleanMcpServer::IsReadOnlyTool(const FString& ToolName)
{
	return ToolName == TEXT("get_studio_info")
		|| ToolName == TEXT("list_prefabs")
		|| ToolName == TEXT("preview_psd")
		|| ToolName == TEXT("check_skin_psd");
}

FString FAssetCleanMcpServer::ResolveProjectPath(const FString& RawPath) const
{
	const FString Trimmed = RawPath.TrimStartAndEnd();
	if (Trimmed.IsEmpty())
	{
		return FString();
	}
	if (!FPaths::IsRelative(Trimmed))
	{
		return FPaths::ConvertRelativePathToFull(Trimmed);
	}
	return FPaths::ConvertRelativePathToFull(FPaths::Combine(GetProjectRoot(), Trimmed));
}

TSharedRef<FJsonObject> FAssetCleanMcpServer::ExecuteToolOnGameThread(
	const FString& ToolName,
	const TSharedPtr<FJsonObject>& Args)
{
	auto RunBody = [&]() -> TSharedRef<FJsonObject> {
		auto MakeTextResult = [](const FString& Summary, const TSharedPtr<FJsonObject>& Data, bool bIsError) -> TSharedRef<FJsonObject> {
			TSharedRef<FJsonObject> ContentItem = MakeShared<FJsonObject>();
			ContentItem->SetStringField(TEXT("type"), TEXT("text"));
			ContentItem->SetStringField(TEXT("text"), Summary);

			TArray<TSharedPtr<FJsonValue>> ContentArr;
			ContentArr.Add(MakeShared<FJsonValueObject>(ContentItem));

			TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
			if (bIsError)
			{
				Out->SetBoolField(TEXT("isError"), true);
			}
			Out->SetArrayField(TEXT("content"), ContentArr);
			if (Data.IsValid())
			{
				TSharedRef<FJsonObject> StructObj = MakeShared<FJsonObject>();
				StructObj->SetObjectField(TEXT("data"), Data);
				Out->SetObjectField(TEXT("structuredContent"), StructObj);
			}
			return Out;
		};

		TSharedPtr<FJsonObject> SafeArgs = Args.IsValid() ? Args : MakeShared<FJsonObject>();
		FString Err;

		if (ToolName == TEXT("get_studio_info"))
		{
			IAssetRegistry& Registry = FModuleManager::LoadModuleChecked<FAssetRegistryModule>(TEXT("AssetRegistry")).Get();
			FARFilter Filter;
			Filter.ClassPaths.Add(UWidgetBlueprint::StaticClass()->GetClassPathName());
			Filter.PackagePaths.Add(FName(TEXT("/Game/AssetCleanUI")));
			Filter.bRecursivePaths = true;
			TArray<FAssetData> Assets;
			Registry.GetAssets(Filter, Assets);

			TArray<TSharedPtr<FJsonValue>> ImportedList;
			for (const FAssetData& A : Assets)
			{
				ImportedList.Add(MakeShared<FJsonValueString>(A.PackageName.ToString()));
			}

			TSharedRef<FJsonObject> ProjObj = MakeShared<FJsonObject>();
			ProjObj->SetStringField(TEXT("path"), GetProjectRoot());
			ProjObj->SetStringField(TEXT("name"), FApp::GetProjectName());

			TSharedRef<FJsonObject> Data = MakeShared<FJsonObject>();
			Data->SetStringField(TEXT("engine"), TEXT("unreal-umg"));
			Data->SetStringField(TEXT("unrealVersion"), FEngineVersion::Current().ToString());
			Data->SetObjectField(TEXT("project"), ProjObj);
			Data->SetArrayField(TEXT("importedPrefabs"), ImportedList);

			const FString Summary = FString::Printf(
				TEXT("Unreal 工程：%s（UE %s，已导入 WidgetBlueprint %d 个）"),
				*GetProjectRoot(),
				*FEngineVersion::Current().ToString(),
				ImportedList.Num());
			return MakeTextResult(Summary, Data, false);
		}

		if (ToolName == TEXT("list_prefabs"))
		{
			FString FilterStr;
			SafeArgs->TryGetStringField(TEXT("filter"), FilterStr);
			FilterStr = FilterStr.ToLower();
			double LimitNum = 200.0;
			SafeArgs->TryGetNumberField(TEXT("limit"), LimitNum);
			const int32 Limit = FMath::Max(1, FMath::RoundToInt(LimitNum));

			IAssetRegistry& Registry = FModuleManager::LoadModuleChecked<FAssetRegistryModule>(TEXT("AssetRegistry")).Get();
			FARFilter Filter;
			Filter.ClassPaths.Add(UWidgetBlueprint::StaticClass()->GetClassPathName());
			Filter.PackagePaths.Add(FName(TEXT("/Game")));
			Filter.bRecursivePaths = true;
			TArray<FAssetData> Assets;
			Registry.GetAssets(Filter, Assets);

			TArray<TSharedPtr<FJsonValue>> Items;
			for (const FAssetData& A : Assets)
			{
				const FString PkgPath = A.PackageName.ToString();
				if (!FilterStr.IsEmpty() && !PkgPath.ToLower().Contains(FilterStr))
				{
					continue;
				}
				TSharedRef<FJsonObject> Item = MakeShared<FJsonObject>();
				Item->SetStringField(TEXT("path"), PkgPath);
				Item->SetStringField(TEXT("guid"), PkgPath);
				Item->SetBoolField(TEXT("importedByStudio"), PkgPath.StartsWith(TEXT("/Game/AssetCleanUI/")));
				Items.Add(MakeShared<FJsonValueObject>(Item));
				if (Items.Num() >= Limit)
				{
					break;
				}
			}

			TSharedRef<FJsonObject> Data = MakeShared<FJsonObject>();
			Data->SetNumberField(TEXT("total"), Items.Num());
			Data->SetArrayField(TEXT("items"), Items);
			return MakeTextResult(FString::Printf(TEXT("共找到 WidgetBlueprint %d 个"), Items.Num()), Data, false);
		}

		if (ToolName == TEXT("preview_psd") || ToolName == TEXT("import_psd"))
		{
			FString PsdRaw;
			SafeArgs->TryGetStringField(TEXT("psdPath"), PsdRaw);
			FAssetCleanPsdOptions Opts;
			SafeArgs->TryGetStringField(TEXT("name"), Opts.ProjectName);
			SafeArgs->TryGetBoolField(TEXT("keepHidden"), Opts.bKeepHidden);
			SafeArgs->TryGetStringField(TEXT("rulesFile"), Opts.RulesFile);
			if (SafeArgs->HasField(TEXT("useRulesFile")))
			{
				SafeArgs->TryGetBoolField(TEXT("useRulesFile"), Opts.bUseRulesFile);
			}
			const TSharedPtr<FJsonObject>* LayerNamesPtr = nullptr;
			if (SafeArgs->TryGetObjectField(TEXT("layerNames"), LayerNamesPtr) && LayerNamesPtr)
			{
				Opts.LayerNames = *LayerNamesPtr;
			}
			double LimitNum = 300.0;
			if (SafeArgs->TryGetNumberField(TEXT("layerLimit"), LimitNum))
			{
				Opts.LayerLimit = FMath::Max(1, FMath::RoundToInt(LimitNum));
			}

			const FString ResolvedPsd = ResolveProjectPath(PsdRaw);
			TSharedPtr<FJsonObject> Res = (ToolName == TEXT("preview_psd"))
				? FAssetCleanUmgImporter::PreviewPsd(ResolvedPsd, Opts, Err)
				: FAssetCleanUmgImporter::ImportPsd(ResolvedPsd, Opts, Err);
			if (!Res.IsValid())
			{
				return MakeTextResult(TEXT("错误：") + Err, nullptr, true);
			}
			if (ToolName == TEXT("preview_psd"))
			{
				FString NameOut;
				Res->TryGetStringField(TEXT("name"), NameOut);
				return MakeTextResult(TEXT("已预览 PSD：") + NameOut, Res, false);
			}
			FString PfPath;
			const TSharedPtr<FJsonObject>* PfPtr = nullptr;
			if (Res->TryGetObjectField(TEXT("prefab"), PfPtr) && PfPtr && PfPtr->IsValid())
			{
				(*PfPtr)->TryGetStringField(TEXT("path"), PfPath);
			}
			return MakeTextResult(TEXT("✓ 已导入 Unreal UMG WidgetBlueprint：") + PfPath, Res, false);
		}

		if (ToolName == TEXT("import_package"))
		{
			FString PkgRaw;
			SafeArgs->TryGetStringField(TEXT("packageDir"), PkgRaw);
			TSharedPtr<FJsonObject> Res = FAssetCleanUmgImporter::ImportPackage(ResolveProjectPath(PkgRaw), Err);
			if (!Res.IsValid())
			{
				return MakeTextResult(TEXT("错误：") + Err, nullptr, true);
			}
			FString PfPath;
			const TSharedPtr<FJsonObject>* PfPtr = nullptr;
			if (Res->TryGetObjectField(TEXT("prefab"), PfPtr) && PfPtr && PfPtr->IsValid())
			{
				(*PfPtr)->TryGetStringField(TEXT("path"), PfPath);
			}
			return MakeTextResult(TEXT("✓ 已导入项目包到 Unreal UMG：") + PfPath, Res, false);
		}

		if (ToolName == TEXT("export_skin_psd"))
		{
			FString PrefabPath, OutDirRaw;
			SafeArgs->TryGetStringField(TEXT("prefab"), PrefabPath);
			SafeArgs->TryGetStringField(TEXT("outputDir"), OutDirRaw);
			const FString OutDir = OutDirRaw.IsEmpty() ? FString() : ResolveProjectPath(OutDirRaw);
			TSharedPtr<FJsonObject> Res = FAssetCleanUmgSkin::ExportSkinPsd(PrefabPath, OutDir, Err);
			if (!Res.IsValid())
			{
				return MakeTextResult(TEXT("错误：") + Err, nullptr, true);
			}
			FString PsdPath;
			Res->TryGetStringField(TEXT("psdPath"), PsdPath);
			return MakeTextResult(TEXT("✓ 已导出 UMG 换皮模板：") + PsdPath, Res, false);
		}

		if (ToolName == TEXT("check_skin_psd"))
		{
			FString PsdRaw;
			SafeArgs->TryGetStringField(TEXT("psdPath"), PsdRaw);
			TSharedPtr<FJsonObject> Res = FAssetCleanUmgSkin::CheckSkinPsd(ResolveProjectPath(PsdRaw), Err);
			if (!Res.IsValid())
			{
				return MakeTextResult(TEXT("错误：") + Err, nullptr, true);
			}
			const TArray<TSharedPtr<FJsonValue>>* Imgs = nullptr;
			const int32 Count = (Res->TryGetArrayField(TEXT("images"), Imgs) && Imgs) ? Imgs->Num() : 0;
			return MakeTextResult(FString::Printf(TEXT("检查完成：涉及 %d 张贴图"), Count), Res, false);
		}

		if (ToolName == TEXT("apply_skin_psd"))
		{
			FString PsdRaw;
			SafeArgs->TryGetStringField(TEXT("psdPath"), PsdRaw);
			TSharedPtr<FJsonObject> Res = FAssetCleanUmgSkin::ApplySkinPsd(ResolveProjectPath(PsdRaw), Err);
			if (!Res.IsValid())
			{
				return MakeTextResult(TEXT("错误：") + Err, nullptr, true);
			}
			FString Status;
			Res->TryGetStringField(TEXT("status"), Status);
			return MakeTextResult(TEXT("✓ 换皮应用状态：") + Status, Res, false);
		}

		return MakeTextResult(TEXT("未知工具：") + ToolName, nullptr, true);
	};

	if (IsInGameThread())
	{
		return RunBody();
	}

	TSharedPtr<FJsonObject> ResultHolder;
	FEvent* DoneEvent = FPlatformProcess::GetSynchEventFromPool(true);
	AsyncTask(ENamedThreads::GameThread, [&]() {
		ResultHolder = RunBody();
		DoneEvent->Trigger();
	});
	const bool bSignaled = DoneEvent->Wait(120 * 1000);
	FPlatformProcess::ReturnSynchEventToPool(DoneEvent);

	if (!bSignaled || !ResultHolder.IsValid())
	{
		TSharedRef<FJsonObject> TimeoutItem = MakeShared<FJsonObject>();
		TimeoutItem->SetStringField(TEXT("type"), TEXT("text"));
		TimeoutItem->SetStringField(TEXT("text"), TEXT("错误：Unreal 主线程执行工具超时"));
		TArray<TSharedPtr<FJsonValue>> Arr;
		Arr.Add(MakeShared<FJsonValueObject>(TimeoutItem));
		TSharedRef<FJsonObject> ErrOut = MakeShared<FJsonObject>();
		ErrOut->SetBoolField(TEXT("isError"), true);
		ErrOut->SetArrayField(TEXT("content"), Arr);
		return ErrOut;
	}
	return ResultHolder.ToSharedRef();
}

TArray<TSharedPtr<FJsonValue>> FAssetCleanMcpServer::BuildToolDefinitions() const
{
	TArray<TSharedPtr<FJsonValue>> Out;
	Out.Add(MakeShared<FJsonValueObject>(MakeToolDef(
		TEXT("get_studio_info"),
		TEXT("Show Unreal project path, engine version, and imported AssetClean UMG WidgetBlueprints."),
		{}, {}, true, false)));
	Out.Add(MakeShared<FJsonValueObject>(MakeToolDef(
		TEXT("list_prefabs"),
		TEXT("List UMG WidgetBlueprint assets under /Game/."),
		{ { TEXT("filter"), TEXT("string") }, { TEXT("limit"), TEXT("number") } }, {}, true, false)));
	Out.Add(MakeShared<FJsonValueObject>(MakeToolDef(
		TEXT("preview_psd"),
		TEXT("Preview PSD conversion into Unreal UMG hierarchy without modifying assets."),
		{ { TEXT("psdPath"), TEXT("string") }, { TEXT("name"), TEXT("string") }, { TEXT("keepHidden"), TEXT("boolean") }, { TEXT("rulesFile"), TEXT("string") }, { TEXT("useRulesFile"), TEXT("boolean") }, { TEXT("layerNames"), TEXT("object") }, { TEXT("layerLimit"), TEXT("number") } },
		{ TEXT("psdPath") }, true, false)));
	Out.Add(MakeShared<FJsonValueObject>(MakeToolDef(
		TEXT("import_psd"),
		TEXT("Import PSD directly into an Unreal UMG WidgetBlueprint with incremental update."),
		{ { TEXT("psdPath"), TEXT("string") }, { TEXT("name"), TEXT("string") }, { TEXT("keepHidden"), TEXT("boolean") }, { TEXT("rulesFile"), TEXT("string") }, { TEXT("useRulesFile"), TEXT("boolean") }, { TEXT("layerNames"), TEXT("object") } },
		{ TEXT("psdPath") }, false, false)));
	Out.Add(MakeShared<FJsonValueObject>(MakeToolDef(
		TEXT("import_package"),
		TEXT("Import an AssetClean .zip or package directory into an Unreal UMG WidgetBlueprint."),
		{ { TEXT("packageDir"), TEXT("string") } },
		{ TEXT("packageDir") }, false, false)));
	Out.Add(MakeShared<FJsonValueObject>(MakeToolDef(
		TEXT("export_skin_psd"),
		TEXT("Export an existing Unreal UMG WidgetBlueprint into a layered reskin template folder."),
		{ { TEXT("prefab"), TEXT("string") }, { TEXT("outputDir"), TEXT("string") } },
		{ TEXT("prefab") }, false, false)));
	Out.Add(MakeShared<FJsonValueObject>(MakeToolDef(
		TEXT("check_skin_psd"),
		TEXT("Check which UTexture2D assets and other WidgetBlueprints a reskin PSD or .zip affects."),
		{ { TEXT("psdPath"), TEXT("string") } },
		{ TEXT("psdPath") }, true, false)));
	Out.Add(MakeShared<FJsonValueObject>(MakeToolDef(
		TEXT("apply_skin_psd"),
		TEXT("Back up originals and re-import modified PNG textures in-place keeping Unreal asset references."),
		{ { TEXT("psdPath"), TEXT("string") } },
		{ TEXT("psdPath") }, false, true)));
	return Out;
}
