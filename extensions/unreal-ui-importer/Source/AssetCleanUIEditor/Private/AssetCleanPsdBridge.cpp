#include "AssetCleanPsdBridge.h"
#include "AssetCleanCoreMath.h"

#include "HAL/FileManager.h"
#include "HAL/PlatformMisc.h"
#include "HAL/PlatformProcess.h"
#include "Interfaces/IPluginManager.h"
#include "Misc/FileHelper.h"
#include "Misc/Guid.h"
#include "Misc/Paths.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "Policies/PrettyJsonPrintPolicy.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

FString FAssetCleanPsdBridge::GetBridgeDir()
{
	if (TSharedPtr<IPlugin> Plugin = IPluginManager::Get().FindPlugin(TEXT("AssetCleanUI")))
	{
		return FPaths::ConvertRelativePathToFull(FPaths::Combine(Plugin->GetBaseDir(), TEXT("Resources"), TEXT("Bridge")));
	}
	return FPaths::ConvertRelativePathToFull(FPaths::Combine(FPaths::ProjectPluginsDir(), TEXT("AssetCleanUI"), TEXT("Resources"), TEXT("Bridge")));
}

FString FAssetCleanPsdBridge::GetBridgeScriptPath()
{
	return FPaths::Combine(GetBridgeDir(), TEXT("psd-bridge.cjs"));
}

FString FAssetCleanPsdBridge::GetDocsDir()
{
	return FPaths::Combine(GetBridgeDir(), TEXT("docs"));
}

static FString QuoteArg(const FString& Arg)
{
	FString Escaped = Arg.Replace(TEXT("\""), TEXT("\\\""));
	return FString::Printf(TEXT("\"%s\""), *Escaped);
}

FString FAssetCleanPsdBridge::FindNodeExecutable(FString& OutError)
{
	FString EnvNode = FPlatformMisc::GetEnvironmentVariable(TEXT("ASSETCLEAN_NODE_EXE"));
	if (!EnvNode.IsEmpty() && FPaths::FileExists(EnvNode))
	{
		return EnvNode;
	}

#if PLATFORM_WINDOWS
	const TArray<FString> Candidates = {
		TEXT("C:/Program Files/nodejs/node.exe"),
		TEXT("C:/Program Files (x86)/nodejs/node.exe"),
		FPaths::Combine(FPlatformMisc::GetEnvironmentVariable(TEXT("LOCALAPPDATA")), TEXT("Programs/nodejs/node.exe")),
	};
	for (const FString& Candidate : Candidates)
	{
		if (FPaths::FileExists(Candidate))
		{
			return Candidate;
		}
	}

	int32 ReturnCode = -1;
	FString StdOut;
	FString StdErr;
	if (FPlatformProcess::ExecProcess(TEXT("where.exe"), TEXT("node.exe"), &ReturnCode, &StdOut, &StdErr) && ReturnCode == 0)
	{
		TArray<FString> Lines;
		StdOut.ParseIntoArrayLines(Lines, true);
		for (const FString& Line : Lines)
		{
			const FString Trimmed = Line.TrimStartAndEnd();
			if (!Trimmed.IsEmpty() && FPaths::FileExists(Trimmed))
			{
				return Trimmed;
			}
		}
	}
#else
	const TArray<FString> Candidates = {
		TEXT("/usr/local/bin/node"),
		TEXT("/opt/homebrew/bin/node"),
		TEXT("/usr/bin/node"),
	};
	for (const FString& Candidate : Candidates)
	{
		if (FPaths::FileExists(Candidate))
		{
			return Candidate;
		}
	}
#endif

	OutError = TEXT("未找到本机 Node.js（node.exe）。请安装 Node.js >= 18，或设置环境变量 ASSETCLEAN_NODE_EXE。");
	return FString();
}

TSharedPtr<FJsonObject> FAssetCleanPsdBridge::RunBridge(const TArray<FString>& Args, FString& OutError)
{
	const FString ScriptPath = GetBridgeScriptPath();
	if (!FPaths::FileExists(ScriptPath))
	{
		OutError = FString::Printf(TEXT("缺少 PSD 桥接脚本：%s"), *ScriptPath);
		return nullptr;
	}

	const FString NodeExe = FindNodeExecutable(OutError);
	if (NodeExe.IsEmpty())
	{
		return nullptr;
	}

	const FString TempOutJson = FPaths::Combine(
		FPaths::ProjectSavedDir(),
		TEXT("AssetClean"),
		TEXT("Temp"),
		FString::Printf(TEXT("bridge-%s.json"), *FGuid::NewGuid().ToString(EGuidFormats::Digits)));
	IFileManager::Get().MakeDirectory(*FPaths::GetPath(TempOutJson), true);

	TArray<FString> FullArgs;
	FullArgs.Add(QuoteArg(ScriptPath));
	for (const FString& A : Args)
	{
		FullArgs.Add(QuoteArg(A));
	}
	FullArgs.Add(TEXT("--out"));
	FullArgs.Add(QuoteArg(TempOutJson));

	const FString ParamLine = FString::Join(FullArgs, TEXT(" "));
	int32 ReturnCode = -1;
	FString StdOut;
	FString StdErr;
	const bool bLaunched = FPlatformProcess::ExecProcess(*NodeExe, *ParamLine, &ReturnCode, &StdOut, &StdErr);

	FString JsonText;
	const bool bHasOutFile = FPaths::FileExists(TempOutJson) && FFileHelper::LoadFileToString(JsonText, *TempOutJson);
	IFileManager::Get().Delete(*TempOutJson, false, true, true);

	if (!bLaunched || ReturnCode != 0)
	{
		FString ErrDetail = StdErr.TrimStartAndEnd();
		if (ErrDetail.IsEmpty())
		{
			ErrDetail = StdOut.TrimStartAndEnd();
		}
		if (TSharedPtr<FJsonObject> ErrObj = ParseJsonObject(ErrDetail, OutError))
		{
			FString ErrMsg;
			if (ErrObj->TryGetStringField(TEXT("error"), ErrMsg) && !ErrMsg.IsEmpty())
			{
				OutError = ErrMsg;
				return nullptr;
			}
		}
		OutError = FString::Printf(TEXT("psd-bridge 执行失败（exit=%d）：%s"), ReturnCode, *ErrDetail);
		return nullptr;
	}

	if (!bHasOutFile)
	{
		JsonText = StdOut.TrimStartAndEnd();
	}

	TSharedPtr<FJsonObject> Parsed = ParseJsonObject(JsonText, OutError);
	if (!Parsed.IsValid())
	{
		return nullptr;
	}
	bool bOk = true;
	if (Parsed->TryGetBoolField(TEXT("ok"), bOk) && !bOk)
	{
		FString ErrMsg;
		Parsed->TryGetStringField(TEXT("error"), ErrMsg);
		OutError = ErrMsg.IsEmpty() ? TEXT("psd-bridge 返回 ok=false") : ErrMsg;
		return nullptr;
	}
	return Parsed;
}

bool FAssetCleanPsdBridge::ExtractZipSafe(const FString& ZipPath, const FString& DestDir, FString& OutError)
{
	const FString FullZip = FPaths::ConvertRelativePathToFull(ZipPath);
	const FString FullDest = FPaths::ConvertRelativePathToFull(DestDir);
	if (!FPaths::FileExists(FullZip))
	{
		OutError = FString::Printf(TEXT("找不到压缩包：%s"), *FullZip);
		return false;
	}
	IFileManager::Get().MakeDirectory(*FullDest, true);

#if PLATFORM_WINDOWS
	// Use .NET System.IO.Compression.ZipFile via powershell.exe with strict Zip-Slip path guard (zero Node dependency).
	const FString ScriptBody = TEXT(
		"$ErrorActionPreference = 'Stop'; "
		"Add-Type -AssemblyName System.IO.Compression.FileSystem; "
		"$zipPath = $env:AC_ZIP_PATH; $destRoot = [System.IO.Path]::GetFullPath($env:AC_ZIP_DEST); "
		"if (-not $destRoot.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $destRoot += [System.IO.Path]::DirectorySeparatorChar } "
		"$archive = [System.IO.Compression.ZipFile]::OpenRead($zipPath); "
		"try { "
		"  foreach ($entry in $archive.Entries) { "
		"    $name = $entry.FullName -replace '\\\\','/'; "
		"    if ([string]::IsNullOrEmpty($name) -or $name.EndsWith('/')) { continue } "
		"    if ($name.StartsWith('/') -or $name -match '^[A-Za-z]:') { throw \"Unsafe zip path: $name\" } "
		"    $target = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($destRoot, $name)); "
		"    if (-not $target.StartsWith($destRoot, [System.StringComparison]::OrdinalIgnoreCase)) { throw \"Zip path traversal blocked: $name\" } "
		"    $dir = [System.IO.Path]::GetDirectoryName($target); "
		"    if (-not [string]::IsNullOrEmpty($dir)) { [System.IO.Directory]::CreateDirectory($dir) | Out-Null } "
		"    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true); "
		"  } "
		"} finally { $archive.Dispose() }"
	);

	FPlatformMisc::SetEnvironmentVar(TEXT("AC_ZIP_PATH"), *FullZip);
	FPlatformMisc::SetEnvironmentVar(TEXT("AC_ZIP_DEST"), *FullDest);
	const FString Params = FString::Printf(TEXT("-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"%s\""), *ScriptBody.Replace(TEXT("\""), TEXT("\\\"")));

	int32 ReturnCode = -1;
	FString StdOut;
	FString StdErr;
	const bool bLaunched = FPlatformProcess::ExecProcess(TEXT("powershell.exe"), *Params, &ReturnCode, &StdOut, &StdErr);
	FPlatformMisc::SetEnvironmentVar(TEXT("AC_ZIP_PATH"), TEXT(""));
	FPlatformMisc::SetEnvironmentVar(TEXT("AC_ZIP_DEST"), TEXT(""));

	if (!bLaunched || ReturnCode != 0)
	{
		OutError = FString::Printf(TEXT("解压 .zip 失败：%s"), *StdErr.TrimStartAndEnd());
		return false;
	}
	return true;
#else
	const FString PyScript = TEXT(
		"import os, sys, zipfile\n"
		"zip_path = os.path.abspath(sys.argv[1])\n"
		"dest_root = os.path.realpath(os.path.abspath(sys.argv[2]))\n"
		"os.makedirs(dest_root, exist_ok=True)\n"
		"with zipfile.ZipFile(zip_path, 'r') as zf:\n"
		"    for info in zf.infolist():\n"
		"        name = info.filename.replace('\\\\', '/')\n"
		"        if not name or name.endswith('/'):\n"
		"            continue\n"
		"        mode = (info.external_attr >> 16) & 0o170000\n"
		"        if mode == 0o120000:\n"
		"            raise RuntimeError('Zip symlink entry blocked: ' + name)\n"
		"        if name.startswith('/') or '..' in name.split('/') or (len(name) > 1 and name[1] == ':'):\n"
		"            raise RuntimeError('Unsafe zip path blocked: ' + name)\n"
		"        target = os.path.realpath(os.path.join(dest_root, name))\n"
		"        if not target.startswith(dest_root + os.sep):\n"
		"            raise RuntimeError('Zip path traversal blocked: ' + name)\n"
		"        os.makedirs(os.path.dirname(target), exist_ok=True)\n"
		"        with zf.open(info, 'r') as src, open(target, 'wb') as dst:\n"
		"            dst.write(src.read())\n"
	);
	int32 ReturnCode = -1;
	FString StdOut;
	FString StdErr;
	const FString Params = FString::Printf(TEXT("-c %s %s %s"), *QuoteArg(PyScript), *QuoteArg(FullZip), *QuoteArg(FullDest));
	const bool bLaunched = FPlatformProcess::ExecProcess(TEXT("/usr/bin/python3"), *Params, &ReturnCode, &StdOut, &StdErr);
	if (!bLaunched || ReturnCode != 0)
	{
		OutError = FString::Printf(TEXT("安全解压 .zip 失败：%s"), *StdErr.TrimStartAndEnd());
		return false;
	}
	return true;
#endif
}

FString FAssetCleanPsdBridge::SerializeJson(const TSharedRef<FJsonObject>& Obj, bool bPretty)
{
	FString Out;
	if (bPretty)
	{
		TSharedRef<TJsonWriter<TCHAR, TPrettyJsonPrintPolicy<TCHAR>>> Writer =
			TJsonWriterFactory<TCHAR, TPrettyJsonPrintPolicy<TCHAR>>::Create(&Out);
		FJsonSerializer::Serialize(Obj, Writer);
	}
	else
	{
		TSharedRef<TJsonWriter<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>> Writer =
			TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Out);
		FJsonSerializer::Serialize(Obj, Writer);
	}
	return Out;
}

TSharedPtr<FJsonObject> FAssetCleanPsdBridge::ParseJsonObject(const FString& JsonText, FString& OutError)
{
	TSharedPtr<FJsonObject> Obj;
	TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(JsonText);
	if (!FJsonSerializer::Deserialize(Reader, Obj) || !Obj.IsValid())
	{
		OutError = TEXT("无法解析 JSON 对象");
		return nullptr;
	}
	return Obj;
}

bool FAssetCleanPsdBridge::ComputeFileSha256(const FString& FilePath, FString& OutHash)
{
	TArray<uint8> Bytes;
	if (!FFileHelper::LoadFileToArray(Bytes, *FilePath))
	{
		return false;
	}
	const std::string Hex = AssetCleanCore::Sha256Hex(Bytes.GetData(), static_cast<size_t>(Bytes.Num()));
	OutHash = UTF8_TO_TCHAR(Hex.c_str());
	return true;
}
