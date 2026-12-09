<?php

namespace App\Http\Controllers\Api\App;

use App\Http\Controllers\Controller;
use App\Models\Textbook;
use App\Services\TextbookCatalogService;
use Illuminate\Http\Request;

class TextbookController extends Controller
{
    public function __construct(private readonly TextbookCatalogService $service) {}

    /** 课本目录：只读、只返回启用项，供 App 缓存后离线使用。 */
    public function index(Request $request)
    {
        return $this->success([
            'list' => $this->service->appList($request),
            'server_time_ms' => (int) floor(microtime(true) * 1000),
        ]);
    }

    /** 课本详情：元信息 + 逐页图片 URL + 整本 PDF。停用的课本按不存在处理。 */
    public function show(Textbook $textbook)
    {
        abort_if((int) $textbook->enabled !== 1, 404, '课本不存在');

        return $this->success($this->service->detail($textbook));
    }
}
