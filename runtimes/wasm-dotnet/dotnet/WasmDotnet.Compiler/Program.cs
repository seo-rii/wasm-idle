using System;
using System.Collections.Generic;
using System.Diagnostics.CodeAnalysis;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices.JavaScript;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.Tasks;
#if WASM_DOTNET_CSHARP || WASM_DOTNET_VBNET
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Emit;
using Microsoft.CodeAnalysis.Text;
#endif
#if WASM_DOTNET_CSHARP
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using CSharpSyntaxFactory = Microsoft.CodeAnalysis.CSharp.SyntaxFactory;
#endif
#if WASM_DOTNET_VBNET
using Microsoft.CodeAnalysis.VisualBasic;
#endif
#if WASM_DOTNET_FSHARP
using FSharp.Compiler.CodeAnalysis;
using FSharp.Compiler.Diagnostics;
using Microsoft.FSharp.Control;
using Microsoft.FSharp.Core;
#endif

namespace WasmDotnet.Compiler;

public static partial class CompilerHost
{
    private static readonly Dictionary<string, Assembly> Assemblies = new();
    private static readonly ReferenceSetRegistry<RegisteredReferences> ReferenceSets = new();

    private sealed class RegisteredReferences
    {
        public required ReferenceAssembly[] Assemblies { get; init; }
        public string? Directory { get; init; }
    }

    [JSExport]
    public static string RegisterReferences(string requestJson)
    {
        try
        {
            if (requestJson.Length > 96 * 1024 * 1024) throw new InvalidDataException("Reference JSON exceeds its byte budget.");
            var request = JsonSerializer.Deserialize(requestJson, CompilerJsonContext.Default.RegisterReferencesRequest)
                ?? throw new InvalidDataException("Missing reference registration request.");
            var id = ReferenceSets.Register((request.References ?? []).Select(r => (r.Name, r.BytesBase64 ?? "")).ToArray(), decoded =>
            {
                var references = decoded.Select(r => new ReferenceAssembly { Name = r.Name, DecodedBytes = r.Bytes }).ToArray();
#if WASM_DOTNET_CSHARP || WASM_DOTNET_VBNET
                // Validate PE metadata once, before publishing this set.
                foreach (var reference in references) reference.GetMetadata();
                return new RegisteredReferences { Assemblies = references };
#else
                var directory = Path.Combine(Path.GetTempPath(), "wasm-dotnet-refs-" + Guid.NewGuid().ToString("N"));
                try
                {
                    System.IO.Directory.CreateDirectory(directory);
                    foreach (var reference in references) File.WriteAllBytes(Path.Combine(directory, reference.Name), reference.GetBytes());
                    return new RegisteredReferences { Assemblies = references, Directory = directory };
                }
                catch { if (System.IO.Directory.Exists(directory)) System.IO.Directory.Delete(directory, true); throw; }
#endif
            });
            return JsonSerializer.Serialize(new RegisterReferencesResponse { ReferenceSetId = id }, CompilerJsonContext.Default.RegisterReferencesResponse);
        }
        catch (Exception error)
        {
            return JsonSerializer.Serialize(new RegisterReferencesResponse { Error = error.Message }, CompilerJsonContext.Default.RegisterReferencesResponse);
        }
    }
#if WASM_DOTNET_CSHARP
    private const string RuntimeLanguage = "csharp";
#elif WASM_DOTNET_FSHARP
    private const string RuntimeLanguage = "fsharp";
#elif WASM_DOTNET_VBNET
    private const string RuntimeLanguage = "vbnet";
#else
#error A wasm-dotnet runtime language must be selected.
#endif

    static CompilerHost()
    {
        AppDomain.CurrentDomain.AssemblyResolve += ResolveLoadedAssembly;
    }

    [DynamicDependency(DynamicallyAccessedMemberTypes.PublicMethods | DynamicallyAccessedMemberTypes.PublicProperties, typeof(StdinShim))]
    [DynamicDependency(DynamicallyAccessedMemberTypes.PublicMethods | DynamicallyAccessedMemberTypes.PublicProperties, typeof(Console))]
    [DynamicDependency(DynamicallyAccessedMemberTypes.PublicMethods | DynamicallyAccessedMemberTypes.PublicProperties, typeof(Environment))]
    [DynamicDependency(DynamicallyAccessedMemberTypes.PublicMethods | DynamicallyAccessedMemberTypes.PublicProperties, typeof(int))]
    [DynamicDependency(DynamicallyAccessedMemberTypes.PublicMethods | DynamicallyAccessedMemberTypes.PublicProperties, typeof(string))]
    // User assemblies are compiled after trimming. Preserve array APIs and the
    // delegate used by Array.ConvertAll, including compiler-generated method groups.
    [DynamicDependency(DynamicallyAccessedMemberTypes.PublicMethods, typeof(Array))]
    [DynamicDependency(DynamicallyAccessedMemberTypes.All, typeof(Converter<,>))]
    public static void Main()
    {
    }

    [JSExport]
    [return: JSMarshalAs<JSType.Promise<JSType.String>>]
    public static async Task<string> Compile(string requestJson)
    {
        try
        {
            var request = JsonSerializer.Deserialize(requestJson, CompilerJsonContext.Default.CompileRequest)
                ?? new CompileRequest();
            if (string.IsNullOrWhiteSpace(request.Source))
            {
                return WriteJson(new CompileResponse
                {
                    Success = false,
                    Error = ".NET compilation requires a non-empty source string."
                });
            }

            if (!string.Equals(request.Language, RuntimeLanguage, StringComparison.Ordinal))
            {
                return WriteJson(new CompileResponse
                {
                    Success = false,
                    Error = $"The {RuntimeLanguage} runtime bundle cannot compile {request.Language ?? "an unspecified language"}."
                });
            }

            if (request.ReferenceSetId is not null && request.References is not null)
                throw new InvalidDataException("Specify references or referenceSetId, not both.");
            var registered = request.ReferenceSetId is null ? null : ReferenceSets.Get(request.ReferenceSetId);
            var references = registered?.Assemblies ?? request.References;
            var sourcePath = NormalizeSourcePath(request.SourcePath);

#if WASM_DOTNET_CSHARP
            var result = CompileCSharp(request.Source, references, sourcePath, request.Debug);
#elif WASM_DOTNET_FSHARP
            var result = await CompileFSharp(request.Source, references, sourcePath, request.Debug, registered?.Directory);
#elif WASM_DOTNET_VBNET
            var result = CompileVisualBasic(request.Source, references, sourcePath, request.Debug);
#endif

            if (!result.Success || result.Assembly is null)
            {
                return WriteJson(new CompileResponse
                {
                    Success = false,
                    Diagnostics = result.Diagnostics,
                    Stderr = result.Stderr
                });
            }

            var assemblyId = Guid.NewGuid().ToString("N");
            Assemblies[assemblyId] = result.Assembly;
            return WriteJson(new CompileResponse
            {
                Success = true,
                AssemblyId = assemblyId,
                Debug = result.Debug,
                Diagnostics = result.Diagnostics,
                Logs = result.Logs
            });
        }
        catch (Exception error)
        {
            return WriteJson(new CompileResponse
            {
                Success = false,
                Error = error.ToString()
            });
        }
    }

    [JSExport]
    [return: JSMarshalAs<JSType.Promise<JSType.String>>]
    public static async Task<string> Run(string requestJson)
    {
        var previousOut = Console.Out;
        var previousError = Console.Error;
        try
        {
            var request = JsonSerializer.Deserialize(requestJson, CompilerJsonContext.Default.RunRequest)
                ?? new RunRequest();
            if (request.AssemblyId is null || !Assemblies.TryGetValue(request.AssemblyId, out var assembly))
            {
                return WriteJson(new RunResponse
                {
                    ExitCode = 1,
                    Error = $"Compiled assembly was not found: {request.AssemblyId}"
                });
            }

            var outputBudget = new OutputBudget(request.MaxOutputBytes ?? 1024 * 1024);
            using var stdout = new BoundedOutput(outputBudget, request.LiveConsole ? WriteOutput : null);
            using var stderr = new BoundedOutput(outputBudget, request.LiveConsole ? WriteError : null);
            if (request.LiveConsole) StdinShim.SetReader(new TerminalReader());
            else StdinShim.Set(request.Stdin);
            Console.SetOut(stdout);
            Console.SetError(stderr);
            var entryPoint = assembly.EntryPoint;
            if (entryPoint is null)
            {
                return WriteJson(new RunResponse
                {
                    ExitCode = 1,
                    Stderr = "Compiled assembly does not have an entry point."
                });
            }

            var args = request.Args ?? [];
            var parameters = entryPoint.GetParameters().Length == 0
                ? null
                : new object?[] { args };
            var result = entryPoint.Invoke(null, parameters);
            if (result is Task task)
            {
                await task;
            }

            return WriteJson(new RunResponse
            {
                ExitCode = 0,
                Stdout = stdout.ToString(),
                Stderr = stderr.ToString()
            });
        }
        catch (TargetInvocationException error)
        {
            return WriteJson(new RunResponse
            {
                ExitCode = 1,
                Error = error.InnerException?.ToString() ?? error.ToString()
            });
        }
        catch (Exception error)
        {
            return WriteJson(new RunResponse
            {
                ExitCode = 1,
                Error = error.ToString()
            });
        }
        finally
        {
            StdinShim.Set(null);
            Console.SetOut(previousOut);
            Console.SetError(previousError);
        }
    }

#if WASM_DOTNET_CSHARP
    private static CompileResult CompileCSharp(string source, ReferenceAssembly[]? references, string sourcePath, bool debug)
    {
        using var stream = new MemoryStream();
        using var symbols = new MemoryStream();
        var syntaxTree = CSharpSyntaxTree.ParseText(SourceText.From(RewriteCSharpSource(source), Encoding.UTF8), path: sourcePath);
        // Keep the implicit import in its own document so diagnostics and PDB
        // sequence points retain the line numbers of the user's source.
        var implicitUsings = CSharpSyntaxTree.ParseText(SourceText.From("global using System;", Encoding.UTF8), path: "/__wasm_dotnet__/ImplicitUsings.g.cs");
        var compilation = CSharpCompilation.Create(
            $"WasmIdleCSharp_{Guid.NewGuid():N}",
            [syntaxTree, implicitUsings],
            MetadataReferences(references),
            new CSharpCompilationOptions(OutputKind.ConsoleApplication)
                .WithOptimizationLevel(OptimizationLevel.Debug)
                .WithConcurrentBuild(false));
        var emit = debug
            ? compilation.Emit(stream, symbols, options: new EmitOptions(debugInformationFormat: DebugInformationFormat.PortablePdb, pdbFilePath: Path.ChangeExtension(sourcePath, ".pdb")))
            : compilation.Emit(stream);
        var diagnostics = emit.Diagnostics.Select(ToDiagnostic).ToArray();
        if (!emit.Success)
        {
            return new CompileResult
            {
                Success = false,
                Diagnostics = diagnostics,
                Stderr = string.Join("\n", diagnostics.Select(d => d.Message))
            };
        }

        return LoadCompiledAssembly(stream.ToArray(), debug ? symbols.ToArray() : null, sourcePath, diagnostics);
    }
#endif

#if WASM_DOTNET_VBNET
    private static CompileResult CompileVisualBasic(string source, ReferenceAssembly[]? references, string sourcePath, bool debug)
    {
        using var stream = new MemoryStream();
        using var symbols = new MemoryStream();
        var syntaxTree = VisualBasicSyntaxTree.ParseText(SourceText.From(RewriteVisualBasicSource(source), Encoding.UTF8), path: sourcePath);
        var compilation = VisualBasicCompilation.Create(
            $"WasmIdleVisualBasic_{Guid.NewGuid():N}",
            [syntaxTree],
            MetadataReferences(references),
            new VisualBasicCompilationOptions(OutputKind.ConsoleApplication)
                .WithOptimizationLevel(OptimizationLevel.Debug)
                .WithConcurrentBuild(false)
                .WithOptionStrict(OptionStrict.Off)
                .WithOptionInfer(true)
                .WithOptionExplicit(true));
        var emit = debug
            ? compilation.Emit(stream, symbols, options: new EmitOptions(debugInformationFormat: DebugInformationFormat.PortablePdb, pdbFilePath: Path.ChangeExtension(sourcePath, ".pdb")))
            : compilation.Emit(stream);
        var diagnostics = emit.Diagnostics.Select(ToDiagnostic).ToArray();
        if (!emit.Success)
        {
            return new CompileResult
            {
                Success = false,
                Diagnostics = diagnostics,
                Stderr = string.Join("\n", diagnostics.Select(d => d.Message))
            };
        }

        return LoadCompiledAssembly(stream.ToArray(), debug ? symbols.ToArray() : null, sourcePath, diagnostics);
    }
#endif

#if WASM_DOTNET_FSHARP
    private static async Task<CompileResult> CompileFSharp(string source, ReferenceAssembly[]? references, string virtualSourcePath, bool debug, string? referenceDirectory = null)
    {
        var workDir = Path.Combine(Path.GetTempPath(), $"wasm-dotnet-{Guid.NewGuid():N}");
        Directory.CreateDirectory(workDir);
        var sourcePath = Path.Combine(workDir, Path.GetFileName(virtualSourcePath));
        var outputPath = Path.Combine(workDir, "Program.dll");
        var symbolsPath = Path.Combine(workDir, "Program.pdb");
        File.WriteAllText(sourcePath, RewriteFSharpSource(source), new UTF8Encoding(false));
        var argv = new List<string>
        {
            "fsc.exe",
            "--target:exe",
            "--targetprofile:netcore",
#if WASM_DOTNET_SINGLE_THREAD
            // FCS must resolve assemblies, check types, and generate IL on this Mono thread.
            "--parallelcompilation-",
            "--test:ParallelOff",
#endif
            "--noframework",
            "--simpleresolution",
            "--nowin32manifest",
            debug ? "--debug:portable" : "--debug-",
            "--optimize-",
            $"--out:{outputPath}",
            sourcePath
        };
        if (debug)
        {
            argv.Add($"--pdb:{symbolsPath}");
            argv.Add($"--pathmap:{workDir}={Path.GetDirectoryName(virtualSourcePath)}");
        }
        var referencePaths = ReferenceAssemblyPaths(workDir, references, referenceDirectory);
        argv.AddRange(referencePaths.Select(path => $"-r:{path}"));

        var disabled = Some(false);
        var checker = FSharpChecker.Create(
            null,
            disabled,
            disabled,
            null,
            null,
            disabled,
            disabled,
            disabled,
            disabled,
            disabled,
            disabled,
            null,
            disabled,
            null);
        var result = await FSharpAsync.StartAsTask(
            checker.Compile(argv.ToArray(), null),
            null,
            null);
        var diagnostics = new CompilerDiagnostic[result.Item1.Length];
        for (var index = 0; index < result.Item1.Length; index++)
        {
            diagnostics[index] = ToDiagnostic(result.Item1[index]);
        }
        if (result.Item2 is not null || !File.Exists(outputPath))
        {
            var terminatingException = result.Item2?.Value;
            var stderr = string.Join("\n", new[]
            {
                string.Join("\n", diagnostics.Select(d => d.Message)),
                terminatingException?.ToString()
            }.Where(message => !string.IsNullOrWhiteSpace(message)));
            return new CompileResult
            {
                Success = false,
                Diagnostics = diagnostics,
                Stderr = stderr
            };
        }

        return LoadCompiledAssembly(File.ReadAllBytes(outputPath), debug ? File.ReadAllBytes(symbolsPath) : null, virtualSourcePath, diagnostics);
    }
#endif

#if WASM_DOTNET_CSHARP || WASM_DOTNET_VBNET
    private static IEnumerable<MetadataReference> MetadataReferences(ReferenceAssembly[]? references)
    {
        IEnumerable<MetadataReference> metadataReferences;
        if (references is { Length: > 0 })
        {
            metadataReferences = references.Select(reference =>
                reference.GetMetadata());
        }
        else
        {
            metadataReferences = TrustedPlatformReferencePaths().Select(path => MetadataReference.CreateFromFile(path));
        }

        var stdinAssemblyPath = StdinAssemblyReferencePath();
        if (!string.IsNullOrWhiteSpace(stdinAssemblyPath))
        {
            metadataReferences = metadataReferences.Concat([MetadataReference.CreateFromFile(stdinAssemblyPath)]);
        }
        return metadataReferences;
    }
#endif

#if WASM_DOTNET_FSHARP
    private static string[] ReferenceAssemblyPaths(string workDir, ReferenceAssembly[]? references, string? registeredDirectory)
    {
        string[] paths;
        if (registeredDirectory is not null && references is not null)
        {
            paths = references.Select(r => Path.Combine(registeredDirectory, r.Name)).ToArray();
        }
        else if (references is not { Length: > 0 })
        {
            paths = TrustedPlatformReferencePaths();
        }
        else
        {
            var referenceDir = Path.Combine(workDir, "ref");
            Directory.CreateDirectory(referenceDir);
            paths = references.Select(reference =>
            {
                var fileName = Path.GetFileName(reference.Name);
                if (string.IsNullOrWhiteSpace(fileName))
                {
                    fileName = $"{Guid.NewGuid():N}.dll";
                }
                var path = Path.Combine(referenceDir, fileName);
                File.WriteAllBytes(path, reference.GetBytes());
                return path;
            }).ToArray();
        }

        var stdinAssemblyPath = StdinAssemblyReferencePath();
        if (!string.IsNullOrWhiteSpace(stdinAssemblyPath) && !paths.Contains(stdinAssemblyPath))
        {
            paths = paths.Append(stdinAssemblyPath).ToArray();
        }
        return paths;
    }
#endif

    private static string? StdinAssemblyReferencePath()
    {
        var path = AssemblyLocation(typeof(StdinShim).Assembly);
        return !string.IsNullOrWhiteSpace(path) && File.Exists(path) ? path : null;
    }

    private static string[] TrustedPlatformReferencePaths()
    {
        var raw = AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") as string;
        var paths = string.IsNullOrWhiteSpace(raw)
            ? []
            : raw.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries);
        if (paths.Length > 0)
        {
            return paths;
        }

        return AppDomain.CurrentDomain.GetAssemblies()
            .Select(AssemblyLocation)
            .Where(path => !string.IsNullOrWhiteSpace(path) && File.Exists(path))
            .Distinct(StringComparer.Ordinal)
            .ToArray();
    }

    private static Assembly? ResolveLoadedAssembly(object? sender, ResolveEventArgs args)
    {
        var requestedName = new AssemblyName(args.Name).Name;
        var loaded = AppDomain.CurrentDomain.GetAssemblies()
            .FirstOrDefault(assembly => assembly.GetName().Name == requestedName);
        if (loaded is not null)
        {
            return loaded;
        }

        return requestedName is "System.Runtime" or "netstandard"
            ? typeof(object).Assembly
            : null;
    }

#if WASM_DOTNET_FSHARP
    private static FSharpOption<T> Some<T>(T value) => FSharpOption<T>.Some(value);
#endif

    private static string AssemblyLocation(Assembly assembly)
    {
        try
        {
            return assembly.Location;
        }
        catch
        {
            return "";
        }
    }

#if WASM_DOTNET_CSHARP
    private static string RewriteCSharpSource(string source)
    {
        var root = CSharpSyntaxTree.ParseText(source).GetRoot();
        return new CSharpStdinRewriter().Visit(root)?.ToFullString() ?? source;
    }
#endif

#if WASM_DOTNET_FSHARP
    private static string RewriteFSharpSource(string source) =>
        source
            .Replace("System.Console.ReadLine(", "WasmDotnet.Compiler.StdinShim.ReadLine(")
            .Replace("Console.ReadLine(", "WasmDotnet.Compiler.StdinShim.ReadLine(")
            .Replace("System.Console.In", "WasmDotnet.Compiler.StdinShim.In")
            .Replace("Console.In", "WasmDotnet.Compiler.StdinShim.In");
#endif

#if WASM_DOTNET_VBNET
    private static string RewriteVisualBasicSource(string source) =>
        source
            .Replace("System.Console.ReadLine(", "WasmDotnet.Compiler.StdinShim.ReadLine(")
            .Replace("Console.ReadLine(", "WasmDotnet.Compiler.StdinShim.ReadLine(")
            .Replace("System.Console.In", "WasmDotnet.Compiler.StdinShim.In")
            .Replace("Console.In", "WasmDotnet.Compiler.StdinShim.In");
#endif

#if WASM_DOTNET_CSHARP
    private sealed class CSharpStdinRewriter : CSharpSyntaxRewriter
    {
        public override SyntaxNode? VisitInvocationExpression(InvocationExpressionSyntax node)
        {
            if (
                node.Expression is MemberAccessExpressionSyntax memberAccess &&
                memberAccess.Name.Identifier.ValueText == "ReadLine" &&
                IsConsoleExpression(memberAccess.Expression)
            )
            {
                return node.WithExpression(
                    CSharpSyntaxFactory.ParseExpression("WasmDotnet.Compiler.StdinShim.ReadLine"));
            }

            return base.VisitInvocationExpression(node);
        }

        public override SyntaxNode? VisitMemberAccessExpression(MemberAccessExpressionSyntax node)
        {
            if (node.Name.Identifier.ValueText == "In" && IsConsoleExpression(node.Expression))
            {
                return CSharpSyntaxFactory.ParseExpression("WasmDotnet.Compiler.StdinShim.In");
            }

            return base.VisitMemberAccessExpression(node);
        }

        private static bool IsConsoleExpression(ExpressionSyntax expression)
        {
            var text = expression.ToString();
            return text == "Console" || text == "System.Console";
        }
    }
#endif

#if WASM_DOTNET_CSHARP || WASM_DOTNET_VBNET
    private static CompilerDiagnostic ToDiagnostic(Diagnostic diagnostic)
    {
        var span = diagnostic.Location.GetLineSpan();
        return new CompilerDiagnostic
        {
            FileName = span.Path,
            LineNumber = span.StartLinePosition.Line + 1,
            ColumnNumber = span.StartLinePosition.Character + 1,
            Severity = diagnostic.Severity == DiagnosticSeverity.Warning
                ? "warning"
                : diagnostic.Severity == DiagnosticSeverity.Error
                    ? "error"
                    : "other",
            Message = $"{diagnostic.Id}: {diagnostic.GetMessage()}"
        };
    }
#endif

#if WASM_DOTNET_FSHARP
    private static CompilerDiagnostic ToDiagnostic(FSharpDiagnostic diagnostic) =>
        new()
        {
            FileName = diagnostic.FileName,
            LineNumber = diagnostic.StartLine,
            ColumnNumber = diagnostic.StartColumn,
            EndColumnNumber = diagnostic.EndColumn,
            Severity = diagnostic.Severity == FSharpDiagnosticSeverity.Warning
                ? "warning"
                : diagnostic.Severity == FSharpDiagnosticSeverity.Error
                    ? "error"
                    : "other",
            Message = $"{diagnostic.ErrorNumberPrefix}{diagnostic.ErrorNumber}: {diagnostic.Message}"
        };
#endif

    private static string WriteJson(CompileResponse value) =>
        JsonSerializer.Serialize(value, CompilerJsonContext.Default.CompileResponse);

    private static string WriteJson(RunResponse value) =>
        JsonSerializer.Serialize(value, CompilerJsonContext.Default.RunResponse);

    private static string NormalizeSourcePath(string? sourcePath)
    {
        sourcePath ??= $"/workspace/Program.{(RuntimeLanguage == "csharp" ? "cs" : RuntimeLanguage == "vbnet" ? "vb" : "fs")}";
        if (!sourcePath.StartsWith("/workspace/", StringComparison.Ordinal) || sourcePath.Contains('\\') || sourcePath.Contains('\0') ||
            sourcePath["/workspace/".Length..].Split('/').Any(part => part is "" or "." or ".."))
            throw new InvalidDataException(".NET sourcePath must be a normalized file path below /workspace/.");
        return sourcePath;
    }

    private static CompileResult LoadCompiledAssembly(byte[] assemblyBytes, byte[]? symbolsBytes, string sourcePath, CompilerDiagnostic[] diagnostics)
    {
        var assembly = symbolsBytes is null ? Assembly.Load(assemblyBytes) : Assembly.Load(assemblyBytes, symbolsBytes);
        return new CompileResult
        {
            Success = true,
            Assembly = assembly,
            Diagnostics = diagnostics,
            Debug = symbolsBytes is null ? null : new DebugMetadata
            {
                Format = "portable-pdb", SourcePath = sourcePath,
                AssemblyName = assembly.GetName().Name ?? "", ModuleVersionId = assembly.ManifestModule.ModuleVersionId.ToString(),
                AssemblyBytesBase64 = Convert.ToBase64String(assemblyBytes), SymbolsBytesBase64 = Convert.ToBase64String(symbolsBytes)
            }
        };
    }

    public sealed class CompileRequest
    {
        public string? Source { get; set; }
        public string? Language { get; set; }
        public string[]? Args { get; set; }
        public ReferenceAssembly[]? References { get; set; }
        public string? ReferenceSetId { get; set; }
        public bool Debug { get; set; }
        public string? SourcePath { get; set; }
    }

    public sealed class RegisterReferencesRequest { public ReferenceAssembly[]? References { get; set; } }
    public sealed class RegisterReferencesResponse { public string? ReferenceSetId { get; set; } public string? Error { get; set; } }

    public sealed class ReferenceAssembly
    {
        [JsonIgnore] public byte[]? DecodedBytes { get; set; }
        internal byte[] GetBytes() => DecodedBytes ??= Convert.FromBase64String(BytesBase64 ?? "");
#if WASM_DOTNET_CSHARP || WASM_DOTNET_VBNET
        private MetadataReference? metadata;
        internal MetadataReference GetMetadata() => metadata ??= MetadataReference.CreateFromImage(GetBytes());
#endif
        public string Name { get; set; } = "";
        public string? BytesBase64 { get; set; }
    }

    private sealed class OutputBudget(long limit)
    {
        private long used;

        public void Add(ReadOnlySpan<char> text)
        {
            var count = Encoding.UTF8.GetByteCount(text);
            if (limit <= 0 || count > limit - used)
                throw new IOException($".NET output exceeded {limit} bytes.");
            used += count;
        }
    }

    [JSImport("read", "wasm-idle-terminal")]
    private static partial string? ReadTerminal();

    [JSImport("stdout", "wasm-idle-terminal")]
    private static partial void WriteOutput(string value);

    [JSImport("stderr", "wasm-idle-terminal")]
    private static partial void WriteError(string value);

    private sealed class TerminalReader : TextReader
    {
        private string? chunk = "";
        private int offset;

        public override int Peek()
        {
            while (chunk != null && offset == chunk.Length)
            {
                chunk = ReadTerminal();
                offset = 0;
            }
            return chunk == null ? -1 : chunk[offset];
        }

        public override int Read()
        {
            var value = Peek();
            if (value >= 0) offset++;
            return value;
        }

        public override int Read(char[] destination, int start, int count)
        {
            ArgumentNullException.ThrowIfNull(destination);
            var target = destination.AsSpan(start, count);
            if (count == 0 || Peek() < 0) return 0;
            var length = Math.Min(target.Length, chunk!.Length - offset);
            chunk.AsSpan(offset, length).CopyTo(target);
            offset += length;
            return length;
        }
    }

    private sealed class BoundedOutput(OutputBudget budget, Action<string>? publish) : TextWriter
    {
        private readonly StringBuilder buffer = new();
        public override Encoding Encoding => Encoding.UTF8;
        public override void Write(char value) => Write(new ReadOnlySpan<char>(in value));
        public override void Write(string? value) => Write(value.AsSpan());
        public override void Write(char[] value, int index, int count) => Write(value.AsSpan(index, count));
        public override void Write(ReadOnlySpan<char> value)
        {
            budget.Add(value);
            buffer.Append(value);
            if (!value.IsEmpty) publish?.Invoke(value.ToString());
        }
        public override string ToString() => buffer.ToString();
    }

    public sealed class RunRequest
    {
        public string? AssemblyId { get; set; }
        public string[]? Args { get; set; }
        public string? Stdin { get; set; }
        public bool LiveConsole { get; set; }
        public long? MaxOutputBytes { get; set; }
    }

    private sealed class CompileResult
    {
        public bool Success { get; set; }
        public Assembly? Assembly { get; set; }
        public CompilerDiagnostic[]? Diagnostics { get; set; }
        public string? Stderr { get; set; }
        public string[]? Logs { get; set; }
        public DebugMetadata? Debug { get; set; }
    }

    public sealed class CompileResponse
    {
        public bool Success { get; set; }
        public string? AssemblyId { get; set; }
        public string? Stdout { get; set; }
        public string? Stderr { get; set; }
        public CompilerDiagnostic[]? Diagnostics { get; set; }
        public string[]? Logs { get; set; }
        public string? Error { get; set; }
        public DebugMetadata? Debug { get; set; }
    }

    public sealed class DebugMetadata
    {
        public string Format { get; set; } = "portable-pdb";
        public string SourcePath { get; set; } = "";
        public string AssemblyName { get; set; } = "";
        public string ModuleVersionId { get; set; } = "";
        public string AssemblyBytesBase64 { get; set; } = "";
        public string SymbolsBytesBase64 { get; set; } = "";
    }

    public sealed class RunResponse
    {
        public int? ExitCode { get; set; }
        public string? Stdout { get; set; }
        public string? Stderr { get; set; }
        public string? Error { get; set; }
    }

    public sealed class CompilerDiagnostic
    {
        public string? FileName { get; set; }
        public int LineNumber { get; set; }
        public int? ColumnNumber { get; set; }
        public int? EndColumnNumber { get; set; }
        public string Severity { get; set; } = "other";
        public string Message { get; set; } = "";
    }
}

[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(CompilerHost.RegisterReferencesRequest))]
[JsonSerializable(typeof(CompilerHost.RegisterReferencesResponse))]
[JsonSerializable(typeof(CompilerHost.CompileRequest))]
[JsonSerializable(typeof(CompilerHost.CompileResponse))]
[JsonSerializable(typeof(CompilerHost.ReferenceAssembly))]
[JsonSerializable(typeof(CompilerHost.RunRequest))]
[JsonSerializable(typeof(CompilerHost.RunResponse))]
internal sealed partial class CompilerJsonContext : JsonSerializerContext
{
}
