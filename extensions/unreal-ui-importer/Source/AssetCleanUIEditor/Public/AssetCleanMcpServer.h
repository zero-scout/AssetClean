#pragma once

#include "CoreMinimal.h"
#include "HAL/Runnable.h"
#include "Dom/JsonObject.h"

class FSocket;
class FRunnableThread;

/**
 * Local-only (127.0.0.1) Streamable HTTP MCP server exposing the standard 8 AssetClean tools
 * and 2 markdown documentation resources for Claude Code / Cursor.
 */
class ASSETCLEANUIEDITOR_API FAssetCleanMcpServer : public FRunnable
{
public:
	static constexpr const TCHAR* ServerNameKey = TEXT("assetclean-unreal");
	static constexpr const TCHAR* ProtocolVersion = TEXT("2025-11-25");

	static FAssetCleanMcpServer& Get();

	bool Start(bool bRemember = true, int32 RequestedPort = 0, FString* OutError = nullptr);
	void StopServer(bool bRemember = true);
	bool IsRunning() const { return bRunning.Load(); }

	FString GetUrl() const;
	FString GetProjectRoot() const;
	FString GetProjectIdentity() const;
	int32 GetPort() const { return BoundPort; }

	bool LoadEnabledSetting() const;
	void SaveEnabledSetting(bool bEnabled, int32 PortOverride = 0) const;

	/** Writes .mcp.json (claude) or .cursor/mcp.json (cursor) preserving existing mcpServers entries. */
	bool WriteClientConfig(const FString& ClientName, FString& OutFilePath, FString& OutError) const;

	/** Executes one MCP tool synchronously on the GameThread (also callable by Commandlet E2E). */
	TSharedRef<FJsonObject> ExecuteToolOnGameThread(const FString& ToolName, const TSharedPtr<FJsonObject>& Args);

	// FRunnable interface
	virtual uint32 Run() override;
	virtual void Stop() override;

private:
	FAssetCleanMcpServer() = default;
	~FAssetCleanMcpServer();

	void HandleClientSocket(FSocket* ClientSocket);
	void SendHttpResponse(FSocket* ClientSocket, int32 StatusCode, const FString& StatusText, const FString& BodyUtf8, bool bIncludeBody = true);
	TArray<TSharedPtr<FJsonValue>> BuildToolDefinitions() const;
	TSharedRef<FJsonObject> BuildContextObject() const;
	FString ResolveProjectPath(const FString& RawPath) const;
	FString GetConfigFilePath() const;

	static bool IsReadOnlyTool(const FString& ToolName);

	TAtomic<bool> bRunning{ false };
	TAtomic<bool> bStopRequested{ false };
	FSocket* ListenSocket = nullptr;
	FRunnableThread* WorkerThread = nullptr;

	int32 BoundPort = 0;
	FString ProjectPath;
	FString Identity;
	FString InstanceId;
};
