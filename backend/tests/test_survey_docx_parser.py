"""DOCX 问卷解析回归测试。

不依赖任何客户文件：用 python-docx 在内存里合成一份结构相同的小问卷，
覆盖本项目真实文档里出现过的每一种排版怪癖。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.survey.docx_parser import parse_docx  # noqa: E402

RED = (0xC0, 0x00, 0x00)
BLACK = (0x1C, 0x1C, 0x1C)


def _build_docx() -> bytes:
    import io

    from docx import Document
    from docx.shared import RGBColor

    doc = Document()

    def line(text: str, red: bool = False):
        p = doc.add_paragraph()
        run = p.add_run(text)
        rgb = RED if red else BLACK
        run.font.color.rgb = RGBColor(*rgb)
        return p

    # 封面
    line("某公司中长期激励诊断项目")
    line("员工调研问卷")
    line("红色字为内部说明，不对填答人展示", red=True)
    line("卷首说明：本问卷只用于诊断，不采集姓名。")

    # 内部说明（红字，不应进入题目）
    line("填答路径总览（供内部使用）", red=True)
    line("S1 选 1—3 → 业务管理序列", red=True)

    # 章节（红字标题）
    line("S　甄别与分层（2 题）", red=True)
    line("S1　您目前的岗位类别是？")
    line("【全员｜单选｜对应RP1】", red=True)
    line("1　片/战区负责人")
    line("2　城市负责人")
    line("3　区县负责人")

    line("S2　您的工作年限是？")
    line("【全员｜单选｜对应RP2】", red=True)
    line("1　不满 2 年　2　2—5 年　3　6—10 年")

    # 章节带冒号说明
    line("A　现行激励：目标与规则是否讲得清（3 题）", red=True)

    # 矩阵（列行分段的写法）
    line("A1　对以下事项，您的清楚程度如何？")
    line("【全员｜矩阵｜对应RP2】", red=True)
    line("1 完全不清楚　2 不太清楚　3 一般　4 非常清楚　5 不适用")
    line("a　我的目标是如何确定的")
    line("b　我的激励金额怎么算的")

    # 多选 + 条件作答（用于验证触发项推导）
    line("A2　兑现情况是？")
    line("【业务管理序列｜单选｜对应RP1】", red=True)
    line("1　已足额兑到")
    line("2　兑到一部分")
    line("3　未兑到")
    line("4　不清楚自己是否属于本次兑付")

    line("A3　若上一题为“兑到一部分”或“未兑到”，原因是？")
    line("【业务管理序列·条件作答｜多选｜对应RP1】", red=True)
    line("1　业绩未达")
    line("2　过程动作未达")
    line("3　不清楚原因")

    # 排序题
    line("A4　以下哪些最重要？（最多选 3 项并排序）")
    line("【全员｜排序｜对应RP3】", red=True)
    line("1　收益　2　公平　3　透明　4　确定性")

    # 矩阵的“行：/选项：”写法 + 行跨两段
    line("A5　各指标权重应如何调整？")
    line("【业务管理序列｜矩阵｜对应RP2】", red=True)
    line("行：a 回款　b 净利润　c 回款绝对值")
    line("d 开瓶　e 配额达成")
    line("选项：1　应提高　2　维持　3　应降低")

    # 无字母行的矩阵（斜杠分隔）
    line("A6　四个周期各自最应奖励什么？")
    line("【全员｜矩阵｜对应RP2】", red=True)
    line("行：季度激励　/　半年度激励　/　年度激励")
    line("选项：1　即时业绩　2　阶段结果　3　长期建设")

    # 题干内联选项
    line("A7　近五年您是否经历过跨片区轮换：1　没有　2　1 次　3　2 次及以上")
    line("【片/战区负责人｜单选｜对应RP3】", red=True)
    line("A7b（有经历者）轮换时如何计算：1　分段　2　沿用原区域　3　没有规则")

    # 门控 + 依赖
    line("D　过往经历（1 题）", red=True)
    line("D0　您是否曾被纳入过往激励？")
    line("【全员｜单选｜对应RP5】", red=True)
    line("1　是　2　否　3　不确定")
    line("D1　这些经历对您的影响是？")
    line("【十四五对象｜单选｜对应RP5】", red=True)
    line("1　提高　2　无影响　3　降低")

    # 主观题
    line("G　主观意见（1 题）", red=True)
    line("G1　您最希望改变的一件事是什么？（100 字以内，可不答）")
    line("【全员｜主观题｜对应综合】", red=True)

    # 附录：里面的 “F2、F3 为…” 不能被当成题号
    line("附录一　题目与研究问题对照")
    line("F2、F3、F4 为机制取向题，只用于说明接受度。")
    doc.add_table(rows=2, cols=2)

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _by_id(result):
    return {q["id"]: q for q in result.questions}


def test_header_and_sections():
    r = parse_docx(_build_docx())
    assert "某公司中长期激励诊断项目" in r.title
    ids = [s["id"] for s in r.sections]
    assert ids == ["sec_S", "sec_A", "sec_D", "sec_G"], ids
    # 红字内部说明不能进卷首说明
    assert not any("红色字为内部说明" in line for line in r.intro)


def test_question_types():
    q = _by_id(parse_docx(_build_docx()))
    assert q["S1"]["type"] == "single"
    assert q["A1"]["type"] == "matrix"
    assert q["A3"]["type"] == "multi"
    assert q["A4"]["type"] == "rank"
    assert q["G1"]["type"] == "text"


def test_matrix_parsing_variants():
    q = _by_id(parse_docx(_build_docx()))

    # 列在前、行逐段的写法
    assert len(q["A1"]["columns"]) == 5
    assert [r["value"] for r in q["A1"]["rows"]] == ["a", "b"]

    # “行：/选项：” + 行跨两段的写法
    assert len(q["A5"]["rows"]) == 5, q["A5"]["rows"]
    assert [r["label"] for r in q["A5"]["rows"]][0] == "回款"
    assert len(q["A5"]["columns"]) == 3

    # 无字母序号、斜杠分隔的行
    assert [r["label"] for r in q["A6"]["rows"]] == ["季度激励", "半年度激励", "年度激励"]


def test_options_split_keeps_numeric_labels():
    q = _by_id(parse_docx(_build_docx()))
    # “1　不满 2 年　2　2—5 年” 里的 2 年不能被当成序号
    labels = [o["label"] for o in q["S2"]["options"]]
    assert labels == ["不满 2 年", "2—5 年", "6—10 年"], labels


def test_inline_options_in_question_paragraph():
    q = _by_id(parse_docx(_build_docx()))
    assert len(q["A7"]["options"]) == 3
    assert q["A7"]["title"].startswith("近五年您是否经历过跨片区轮换")
    assert "1　没有" not in q["A7"]["title"]


def test_conditions_derived():
    q = _by_id(parse_docx(_build_docx()))

    # 业务管理序列 → S1 in 1,2,3
    assert q["A2"]["condition"] == {
        "question_id": "S1", "op": "in", "values": ["1", "2", "3"]
    }
    # 条件作答 → 上一题的正向选项；含“不清楚”的选项 4 必须排除
    assert q["A3"]["condition"] == {
        "question_id": "A2", "op": "in", "values": ["2", "3"]
    }, q["A3"]["condition"]
    # 十四五对象 → D0 == 1
    assert q["D1"]["condition"] == {"question_id": "D0", "op": "eq", "value": "1"}


def test_appendix_prose_is_not_a_question():
    r = parse_docx(_build_docx())
    ids = [q["id"] for q in r.questions]
    assert "F2" not in ids and "F3" not in ids, ids


def test_optional_question_flag():
    q = _by_id(parse_docx(_build_docx()))
    assert q["G1"]["required"] is False


def test_text_limit_extracted():
    q = _by_id(parse_docx(_build_docx()))
    assert q["G1"]["max_chars"] == 100


def test_rank_limit_extracted():
    q = _by_id(parse_docx(_build_docx()))
    assert q["A4"]["max_select"] == 3


def test_confidence_reported():
    r = parse_docx(_build_docx())
    assert r.confidence >= 0.9
    assert r.stats["questions"] >= 11


if __name__ == "__main__":
    failed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"PASS {name}")
            except AssertionError as exc:
                failed += 1
                print(f"FAIL {name}: {exc}")
            except Exception as exc:  # noqa: BLE001
                failed += 1
                print(f"ERROR {name}: {type(exc).__name__}: {exc}")
    sys.exit(1 if failed else 0)
