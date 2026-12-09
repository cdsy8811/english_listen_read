<?php

namespace App\Http\Controllers\Api\Admin;

use App\Http\Controllers\Controller;
use App\Models\Textbook;
use App\Services\Admin\TextbookService;
use Illuminate\Http\Request;

class TextbookController extends Controller
{
    public function __construct(private readonly TextbookService $service) {}

    public function index(Request $request)
    {
        return $this->successPage($this->service->list($request));
    }

    public function store(Request $request)
    {
        $data = $request->validate($this->rules());
        $textbook = $this->service->create($data);

        return $this->success($this->service->row($textbook), '创建成功');
    }

    public function update(Request $request, Textbook $textbook)
    {
        $data = $request->validate($this->rules(true));
        $textbook = $this->service->update($textbook, $data);

        return $this->success($this->service->row($textbook), '保存成功');
    }

    public function destroy(Textbook $textbook)
    {
        $this->service->delete($textbook);

        return $this->success(null, '已删除');
    }

    private function rules(bool $partial = false): array
    {
        $presence = $partial ? 'sometimes' : 'required';
        $optional = $partial ? 'sometimes' : 'nullable';

        return [
            'stage' => [$presence, 'string', 'in:primary,junior,senior'],
            'grade' => [$presence, 'integer', 'between:3,12'],
            'publisher' => [$optional, 'string', 'max:64'],
            'title' => [$presence, 'string', 'max:128'],
            'semester' => [$optional, 'string', 'max:16'],
            'cover' => [$optional, 'string', 'max:500'],
            'sort' => [$optional, 'integer', 'min:0', 'max:999999'],
            'enabled' => [$optional, 'integer', 'in:0,1'],
        ];
    }
}
