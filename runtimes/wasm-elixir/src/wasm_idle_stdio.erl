-module(wasm_idle_stdio).
-export([install/1]).

install(Binary) ->
    case whereis(wasm_idle_stdio) of
        undefined -> ok;
        Previous -> unregister(wasm_idle_stdio), exit(Previous, kill)
    end,
    Parent = self(),
    Sink = spawn(fun() ->
        true = register(wasm_idle_stdio, self()),
        Parent ! {stdio_ready, self()},
        loop(<<>>, false, Binary)
    end),
    receive {stdio_ready, Sink} -> group_leader(Sink, Parent) end.

loop(Pending, Eof, Binary) ->
    receive
        {io_request, From, Ref, Req} ->
            {Reply, Rest, Done, Mode} =
                try request(Req, Pending, Eof, Binary)
                catch _:_ -> {{error, badarg}, Pending, Eof, Binary}
                end,
            From ! {io_reply, Ref, Reply},
            loop(Rest, Done, Mode)
    end.

request({requests, Requests}, P, E, B) ->
    lists:foldl(fun(R, {_, P1, E1, B1}) -> request(R, P1, E1, B1) end, {ok, P, E, B}, Requests);
request({put_chars, Enc, Mod, Fun, Args}, P, E, B) ->
    request({put_chars, Enc, apply(Mod, Fun, Args)}, P, E, B);
request({put_chars, Enc, Chars}, P, E, B) ->
    emit(Chars, Enc),
    {ok, P, E, B};
request({get_line, Enc, Prompt}, P, E, B) ->
    emit(Prompt, unicode),
    read(line, Enc, P, E, B, []);
request({get_chars, Enc, Prompt, N}, P, E, B) when is_integer(N), N >= 0 ->
    emit(Prompt, unicode),
    read(N, Enc, P, E, B, []);
request(getopts, P, E, B) ->
    {[{binary, B}, {encoding, unicode}], P, E, B};
request({setopts, Opts}, P, E, B) ->
    {ok, P, E, proplists:get_value(binary, Opts, B)};
request(_, P, E, B) ->
    {{error, request}, P, E, B}.

emit('', _) -> ok;
emit(<<>>, _) -> ok;
emit([], _) -> ok;
emit(Chars, Enc) ->
    Text = unicode:characters_to_binary(Chars, Enc),
    'Elixir.Popcorn.Wasm':'run_js!'(<<"({wasm,args}) => { wasm.writeBeamOutput(args.text); }">>, #{text => Text}).

read(0, Enc, P, E, B, Acc) ->
    reply(Acc, Enc, P, E, B);
read(_, _, <<>>, true, B, []) ->
    {eof, <<>>, true, B};
read(_, Enc, <<>>, true, B, Acc) ->
    reply(Acc, Enc, <<>>, true, B);
read(Kind, Enc, <<>>, false, B, Acc) ->
    {ok, []} = emscripten:run_script_tracked(<<"(wasm) => { wasm.requestBeamInput(); return []; }">>),
    receive {emscripten, {cast, Message}} ->
        case 'Elixir.Jason':'decode!'(Message) of
            nil -> read(Kind, Enc, <<>>, true, B, Acc);
            Data when is_binary(Data) -> read(Kind, Enc, Data, false, B, Acc)
        end
    end;
read(line, Enc, P, E, B, Acc) ->
    case binary:match(P, <<10>>) of
        nomatch -> read(line, Enc, <<>>, E, B, [P|Acc]);
        {Offset, 1} ->
            Size = Offset + 1,
            <<Line:Size/binary, Rest/binary>> = P,
            reply([Line|Acc], Enc, Rest, E, B)
    end;
read(N, latin1, P, E, B, Acc) ->
    Size = min(N, byte_size(P)),
    <<Chunk:Size/binary, Rest/binary>> = P,
    read(N - Size, latin1, Rest, E, B, [Chunk|Acc]);
read(N, unicode, <<C/utf8,Rest/binary>>, E, B, Acc) ->
    read(N - 1, unicode, Rest, E, B, [<<C/utf8>> | Acc]).

reply(Acc, Enc, P, E, B) ->
    Data = iolist_to_binary(lists:reverse(Acc)),
    Result = case B of true -> Data; false -> unicode:characters_to_list(Data, Enc) end,
    {Result, P, E, B}.
